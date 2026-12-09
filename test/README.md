# Tests

`npm test` compiles the extension and runs the tests of `test/server/` with the test runner of Node.js
(`node --test`, Node.js 20 or later). They use the server as it is built in `server/out`, without VS Code.

- `corpus.test.js`: the programs of `corpus/`, the samples of this directory and the fixtures parse without errors,
  and every infix expression is made a tree; the programs of `corpus/` get no error about infix expressions.
- `precedence.test.js`: the trees of infix expressions. Each fixture of `fixtures/precedence/` is rendered with each
  infix expression and each `lazy`/`eta` expression in brackets (`render.js`) and compared with its `.expected`
  file; a list of single expressions is checked the same way.
- `diagnostics.test.js`: the diagnostics about infix expressions and definitions. The first line of each fixture of
  `fixtures/diagnostics/` gives the verdict of the compiler on it, and the `.expected` file the diagnostics of the
  server.
- `tree.test.js`: definition and references of names in nested subexpressions.

## How the expectations were checked

The expectations come from the server, and were checked with the Lama compiler (`lamac` of PLTools/Lama, branch
1.30 with its open pull requests). Brackets around a subexpression do not change how the compiler parses a program,
so the compiler parses a program and its rendering into the same AST exactly when the server reads its infix
expressions as the compiler does. Each fixture of `fixtures/precedence/` and each program of `corpus/` was checked
this way, and the single expressions of `precedence.test.js` as arguments of `write`. The verdicts at the top of
the fixtures of `fixtures/diagnostics/` are the compiler's.

When the compiler's reading depends on the context, the server keeps one reading and warns (see the `warn_*`
fixtures): `lazy` or `eta` followed by an operator or a postfix, an operator which `before` or `after` defines
again while it keeps its old level, and an operator which is also a shorter one followed by a unary minus.

## Where the programs come from

- `*.lama` in this directory: the samples of this repository.
- `corpus/`, `fixtures/precedence/` and `fixtures/diagnostics/`: small programs written for these tests.
- `fixtures/lib/*.i`: the lines about infix operators of the interface files of the units of the standard library
  of Lama (`List`, `Fun`, `Buffer`, `Data`, `Ref`, `STM`, `Ostap`), as the compiler writes them; the tests read them
  instead of the sources of these units.

No program of the Lama repository is copied here: that repository is under GPL-3.0, and this one has no license
file yet.
