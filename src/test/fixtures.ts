import { TestCase } from '../runner';

/** Fresh cases for each test; no dependency on ignored local examples. */
export function sortingCases(): TestCase[] {
  return [
    { id: 'unsorted', input: '5\n5 1 4 2 3\n', expectedOutput: '1 2 3 4 5' },
    { id: 'negatives_and_duplicates', input: '8\n3 -1 0 3 -5 2 -1 0\n', expectedOutput: '-5 -1 -1 0 0 2 3 3' },
    { id: 'already_sorted', input: '5\n-2 0 1 4 9\n', expectedOutput: '-2 0 1 4 9' },
    { id: 'reverse_sorted', input: '5\n9 7 5 3 1\n', expectedOutput: '1 3 5 7 9' },
    { id: 'single_number', input: '1\n42\n', expectedOutput: '42' },
    { id: 'empty_array', input: '0\n', expectedOutput: '' },
  ];
}

export const sortingSources = {
  c: String.raw`
#include <stdio.h>
#include <stdlib.h>

static int compare(const void *left, const void *right) {
    int a = *(const int *)left;
    int b = *(const int *)right;
    return (a > b) - (a < b);
}

int main(void) {
    int n;
    if (scanf("%d", &n) != 1 || n < 0) return 1;
    int *numbers = n > 0 ? calloc((size_t)n, sizeof *numbers) : NULL;
    if (n > 0 && numbers == NULL) return 1;
    for (int i = 0; i < n; ++i) {
        if (scanf("%d", &numbers[i]) != 1) {
            free(numbers);
            return 1;
        }
    }
    if (n > 1) qsort(numbers, (size_t)n, sizeof *numbers, compare);
    for (int i = 0; i < n; ++i) {
        if (i > 0) putchar(' ');
        printf("%d", numbers[i]);
    }
    putchar('\n');
    free(numbers);
    return 0;
}
`,
  cpp: String.raw`
#include <algorithm>
#include <iostream>
#include <vector>

int main() {
    int n;
    std::cin >> n;
    std::vector<int> numbers(n);
    for (int& number : numbers) std::cin >> number;
    std::sort(numbers.begin(), numbers.end());
    for (int i = 0; i < n; ++i) {
        if (i > 0) std::cout << ' ';
        std::cout << numbers[i];
    }
    std::cout << '\n';
}
`,
  go: String.raw`
package main

import (
    "bufio"
    "fmt"
    "os"
    "sort"
)

func main() {
    in := bufio.NewReader(os.Stdin)
    out := bufio.NewWriter(os.Stdout)
    defer out.Flush()
    var n int
    fmt.Fscan(in, &n)
    numbers := make([]int, n)
    for i := range numbers {
        fmt.Fscan(in, &numbers[i])
    }
    sort.Ints(numbers)
    for i, number := range numbers {
        if i > 0 {
            fmt.Fprint(out, " ")
        }
        fmt.Fprint(out, number)
    }
    fmt.Fprintln(out)
}
`,
};
