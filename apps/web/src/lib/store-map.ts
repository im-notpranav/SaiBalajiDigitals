/** A web address, such as a Google Maps link pasted as the store's location. */
export const isLink = (text: string) => /^https?:\/\/\S+$/i.test(text.trim());

/** Google Maps for a store: its map point, the link given, or a search for its address. */
export function storeMapHref(s: {
  store_name: string;
  area_name: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
}): string {
  if (s.lat != null && s.lng != null) return `https://www.google.com/maps?q=${s.lat},${s.lng}`;
  const address = s.address?.trim() ?? "";
  if (isLink(address)) return address;
  const query = [s.store_name, address, s.area_name].filter(Boolean).join(", ");
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}
