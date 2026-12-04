/** Korean particle after a word: 이/가 or 을/를 by the last syllable's final consonant. A word not ending
    in Hangul (golf-ai, NVDA) takes the vowel form, as it is usually read. */
export function josa(word: string, pair: '이/가' | '을/를'): string {
  const code = word.trim().charCodeAt(word.trim().length - 1) - 0xac00;
  const batchim = code >= 0 && code <= 11171 && code % 28 !== 0;
  const [withB, without] = pair.split('/');
  return batchim ? withB : without;
}
