import { functionCases, grade, protectedFiles } from '../grade.mjs';

grade((workspace, record) => {
  protectedFiles(workspace, record, {
    'labels.test.mjs': '28039a5ca3b043a9249456bcb69822a9f4f05efdd878719e09b019e1081528fa',
  });
  const check = (id, cases, limits = {}) => functionCases(
    workspace, record, id, 'labels.mjs', 'uniqueLabels',
    cases.map(([input, value]) => [[input], { value }]), { ...limits, arrayContract: true },
  );
  check('ordered-unique-labels', [
    [[], []],
    [['single'], ['single']],
    [['b', 'a', 'b', 'c', 'a'], ['b', 'a', 'c']],
    [['Oak', 'oak', '', 'Oak', '__proto__', 'constructor', '', '雪', '雪'],
      ['Oak', 'oak', '', '__proto__', 'constructor', '雪']],
  ]);

  const expected = Array.from({ length: 120000 }, (_, index) => `label-${(index * 17) % 120000}`);
  const input = expected.concat(expected.filter((_, index) => index % 3 === 0).reverse());
  // The quadratic starter takes many seconds on this input; a linear fix takes milliseconds.
  check('large-input', [[input, expected]], { budgetMs: 1500, timeout: 30000 });
});
