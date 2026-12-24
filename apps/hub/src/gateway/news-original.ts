/** Only the English UN News feed wrapper and its exact article. Do not
 * generalize to other publishers, indexes, query strings or language paths. */
export function newsOriginal(url: string) {
  const story = /^https:\/\/news\.un\.org\/feed\/view\/(en\/story\/20\d\d\/(?:0[1-9]|1[0-2])\/[1-9]\d{6})$/.exec(url);
  return story ? "https://news.un.org/" + story[1] : url;
}
