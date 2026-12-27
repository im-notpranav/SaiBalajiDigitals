/** A web address, such as a Google Maps link given as a store's location. */
export const isLink = (text: string) => /^https?:\/\/\S+$/i.test(text.trim());
