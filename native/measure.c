#define _DEFAULT_SOURCE
#define _DARWIN_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#include <sys/resource.h>
#include <sys/wait.h>
#include <sys/types.h>
#include <signal.h>
#include <unistd.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <fcntl.h>
#include <math.h>
#ifdef __APPLE__
#include <libproc.h>
#include <mach/mach_time.h>
#endif

/* Only protocol messages go to fd 3. The submission cannot inherit that fd. */
static volatile sig_atomic_t child_pid = 0;
static volatile sig_atomic_t cancelled = 0;

static void stop_child(int sig) {
    (void)sig;
    cancelled = 1;
    if (child_pid > 0) kill(-(pid_t)child_pid, SIGKILL);
}

static double milliseconds(struct timespec a, struct timespec b) {
    return (b.tv_sec - a.tv_sec) * 1000.0 + (b.tv_nsec - a.tv_nsec) / 1000000.0;
}

static double live_cpu_ms(pid_t pid) {
#ifdef __APPLE__
    struct rusage_info_v2 info;
    static mach_timebase_info_data_t timebase;
    if (!timebase.denom && mach_timebase_info(&timebase) != KERN_SUCCESS) return -1;
    if (proc_pid_rusage(pid, RUSAGE_INFO_V2, (rusage_info_t *)&info) == 0) {
        /* These counters use Mach ticks, which differ from ns on Apple Silicon.
         * Final displayed CPU comes separately from wait4's timeval fields. */
        double ticks = (double)info.ri_user_time + info.ri_system_time
            + info.ri_child_user_time + info.ri_child_system_time;
        return ticks * timebase.numer / timebase.denom / 1000000.0;
    }
#else
    char filename[64], data[4096];
    snprintf(filename, sizeof(filename), "/proc/%ld/stat", (long)pid);
    FILE *file = fopen(filename, "r");
    if (!file) return -1;
    char *line = fgets(data, sizeof(data), file);
    fclose(file);
    if (!line) return -1;
    char *end = strrchr(data, ')');
    if (!end) return -1;
    char *context = NULL;
    char *token = strtok_r(end + 2, " ", &context);
    long long ticks = 0;
    for (int field = 3; token && field <= 17; field++, token = strtok_r(NULL, " ", &context)) {
        if (field >= 14) {
            long long value = strtoll(token, NULL, 10);
            if (value > 0) ticks += value;
        }
    }
    long hz = sysconf(_SC_CLK_TCK);
    if (hz > 0) return ticks * 1000.0 / hz;
#endif
    return -1;
}

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "--probe") == 0) {
        puts("cpjudge-process-accounting-v1");
        return 0;
    }
    if (argc < 3) return 125;
    char *end = NULL;
    double cpu_limit = strtod(argv[1], &end);
    if (!end || *end || !isfinite(cpu_limit) || cpu_limit <= 0 || cpu_limit > 3600000) return 125;
    FILE *metrics = fdopen(3, "w");
    if (!metrics) return 125;
    fcntl(3, F_SETFD, FD_CLOEXEC);
    struct sigaction action;
    memset(&action, 0, sizeof(action));
    action.sa_handler = stop_child;
    sigemptyset(&action.sa_mask);
    sigaction(SIGTERM, &action, NULL);
    sigaction(SIGINT, &action, NULL);
    struct timespec started, ended;
    clock_gettime(CLOCK_MONOTONIC, &started);
    pid_t pid = fork();
    if (pid < 0) { fclose(metrics); return 125; }
    if (pid == 0) {
        close(3);
        setpgid(0, 0);
        signal(SIGTERM, SIG_DFL);
        signal(SIGINT, SIG_DFL);
        struct rlimit limit;
        limit.rlim_cur = (rlim_t)(cpu_limit / 1000.0) + 1;
        limit.rlim_max = limit.rlim_cur + 1;
        setrlimit(RLIMIT_CPU, &limit);
        execvp(argv[2], &argv[2]);
        perror("cpjudge: could not execute program");
        _exit(127);
    }
    child_pid = pid;
    setpgid(pid, pid);
    fprintf(metrics, "{\"event\":\"spawn\",\"pid\":%ld}\n", (long)pid);
    fflush(metrics);
    int status = 0, cpu_exceeded = 0;
    struct rusage usage;
    memset(&usage, 0, sizeof(usage));
    for (;;) {
        pid_t result = wait4(pid, &status, WNOHANG, &usage);
        if (result == pid) break;
        if (result < 0 && errno != EINTR) {
            stop_child(SIGTERM);
            fclose(metrics);
            return 125;
        }
        if (cancelled || live_cpu_ms(pid) > cpu_limit) {
            if (!cancelled) cpu_exceeded = 1;
            kill(-pid, SIGKILL);
        }
        struct timespec pause = {0, 5000000};
        nanosleep(&pause, NULL);
    }
    child_pid = 0;
    clock_gettime(CLOCK_MONOTONIC, &ended);
    /* Don't leave descendants behind after the main submission exits. */
    kill(-pid, SIGKILL);
    double user_ms = usage.ru_utime.tv_sec * 1000.0 + usage.ru_utime.tv_usec / 1000.0;
    double system_ms = usage.ru_stime.tv_sec * 1000.0 + usage.ru_stime.tv_usec / 1000.0;
    uint64_t peak = (uint64_t)usage.ru_maxrss;
#ifndef __APPLE__
    peak *= 1024;
#endif
    int exit_code = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
    int term_signal = WIFSIGNALED(status) ? WTERMSIG(status) : 0;
    if (user_ms + system_ms > cpu_limit || term_signal == SIGXCPU) cpu_exceeded = 1;
    fprintf(metrics,
        "{\"event\":\"exit\",\"cpuTimeMs\":%.6f,\"wallTimeMs\":%.6f,"
        "\"peakMemoryBytes\":%llu,\"exitCode\":%d,\"cpuExceeded\":%s}\n",
        user_ms + system_ms, milliseconds(started, ended),
        (unsigned long long)peak, exit_code, cpu_exceeded ? "true" : "false");
    fclose(metrics);
    return exit_code;
}
