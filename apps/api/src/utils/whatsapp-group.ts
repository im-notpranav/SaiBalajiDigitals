/** Only a WhatsApp group's invite link may be saved and opened. Same as isGroupLink in apps/web/src/lib/share-picture.ts. */
export const isGroupLink = (link: string | null | undefined): link is string => /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]{10,64}(\?[\w=&-]*)?$/.test(link ?? "");
