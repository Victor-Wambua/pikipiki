/** "1 contract", "2 contracts", "0 contracts": the number and the right form of the word, for every count in a sentence. */
export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;
