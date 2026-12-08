/** the message of «Поделиться» → «Скопировать ссылку» (Core: share.LINK) */
export const isShareLink = (text: string) => /hearth:[12]:[A-Za-z0-9_+=-]+/.test(text);
export const isShareFile = (name: string) => /\.hearth$/i.test(name);
