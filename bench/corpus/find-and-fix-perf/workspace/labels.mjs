export function uniqueLabels(labels) {
  const unique = [];
  for (const label of labels) {
    if (!unique.includes(label)) unique.push(label);
  }
  return unique;
}
