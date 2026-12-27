// Tree-sitter 0.25 disables optimization for large lexers to speed up native
// builds. Compile the distributed WASM for size, including both lexer functions.
#include "tree_sitter/parser.h"

#pragma clang attribute push(__attribute__((minsize)), apply_to = function)
#include "generated.c"
#pragma clang attribute pop
