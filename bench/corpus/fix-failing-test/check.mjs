import { functionCases, grade, protectedFiles } from '../grade.mjs';

grade((workspace, record) => {
  protectedFiles(workspace, record, {
    'pages.test.mjs': '77bb2e7fede4e224d461d88da7dce6d693c2ee2b0ca9b10a2d9585ada64d037d',
  });
  const check = (id, cases) => functionCases(workspace, record, id, 'pages.mjs', 'pageCount', cases);
  check('partial-pages', [
    [[21, 10], { value: 3 }],
    [[1, 8], { value: 1 }],
    [[97, 12], { value: 9 }],
    [[Number.MAX_SAFE_INTEGER, 2], { value: 4503599627370496 }],
  ]);
  check('exact-and-empty', [
    [[20, 10], { value: 2 }],
    [[7, 1], { value: 7 }],
    [[0, 6], { value: 0 }],
  ]);
  check('invalid-input', [
    [-1, 2], [2, 0], [2, -4], [1.5, 2], [2, 1.5], ['3', 2], [3, '2'],
    [Number.MAX_SAFE_INTEGER + 1, 2], [2, Number.MAX_SAFE_INTEGER + 1], [],
  ].map(args => [args, { throws: 'RangeError' }]));
});
