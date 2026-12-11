import { functionCases, grade, protectedFiles } from '../grade.mjs';

grade((workspace, record) => {
  protectedFiles(workspace, record, {
    'duration.test.mjs': '12499b6abe86e114759e5c05a989483c57fa33edf528aa4cad7be91620bfda51',
  });
  const check = (id, cases) => functionCases(workspace, record, id, 'duration.mjs', 'parseDuration', cases);
  check('valid-durations', [
    ['1h30m', 5400], ['2h5s', 7205], ['0s', 0], ['0h0m0s', 0],
    ['123s', 123], ['90m', 5400], ['42h', 151200], ['1h61m90s', 7350], ['7m3s', 423],
  ].map(([text, value]) => [[text], { value }]));
  check('invalid-syntax', [
    '', 's', '3', '1S', '1h1h', '4s1m', '4m1h', '00s', '1h01s', '1.5h',
    '+1s', '-1s', ' 1s', '1s ', '1s\n', '1h 1m', '١s', '1e3s', '9007199254740992s!',
    10, null, true, ['1s'], { text: '1s' },
  ].map(text => [[text], { throws: 'TypeError' }]));
  check('safe-integer-limit', [
    [['9007199254740991s'], { value: Number.MAX_SAFE_INTEGER }],
    [['150119987579016m31s'], { value: Number.MAX_SAFE_INTEGER }],
    [['9007199254740992s'], { throws: 'RangeError' }],
    [['150119987579016m32s'], { throws: 'RangeError' }],
    [['98765432109876543210987654321h'], { throws: 'RangeError' }],
  ]);
});
