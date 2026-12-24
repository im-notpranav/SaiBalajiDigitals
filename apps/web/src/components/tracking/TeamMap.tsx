import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { format } from "date-fns";
import type { LivePerson, TrackShift, TrackStatus } from "@/api/tracking";

/**
 * The map: Leaflet with OpenStreetMap pictures, both free. If the office ever outgrows the free
 * map server, VITE_MAP_TILES names another one.
 */
const TILES =
  (import.meta.env.VITE_MAP_TILES as string | undefined) ||
  "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const HYDERABAD: L.LatLngTuple = [17.385, 78.4867];
const BLUE = "#1677ff";
const ORANGE = "#ff7a00";
const LIGHT_ORANGE = "#ffb35c";
const RED = "#ef4444";

export const PIN: Record<TrackStatus, string> = {
  MOVING: BLUE,
  STILL: ORANGE,
  LOCATION_OFF: RED,
  NO_SIGNAL: RED,
  NOT_STARTED: LIGHT_ORANGE,
  ENDED: LIGHT_ORANGE,
};
/** A silence longer than this on the way is drawn dashed: the road in between is not known. */
const GAP_MS = 15 * 60_000;

/** Names go in as text, never as HTML. */
function words(...lines: string[]) {
  const box = document.createElement("div");
  for (const line of lines) box.appendChild(document.createElement("div")).textContent = line;
  return box;
}

function pin(name: string, colour: string, picked: boolean) {
  const dot = document.createElement("span");
  dot.textContent = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? "")
    .join("")
    .toUpperCase();
  dot.style.cssText = `display:flex;align-items:center;justify-content:center;width:100%;height:100%;border-radius:9999px;background:${colour};color:#fff;font:700 12px var(--font-sans);border:2px solid #fff;box-shadow:0 2px 8px rgba(22,119,255,.45)`;
  const size = picked ? 42 : 32;
  return L.divIcon({ html: dot, className: "", iconSize: [size, size] });
}

/** The last known place, or where the person logged in while the phone has sent nothing. */
export const placeOf = (p: LivePerson): L.LatLngTuple =>
  p.track?.last_lat != null && p.track.last_lng != null
    ? [p.track.last_lat, p.track.last_lng]
    : [p.in_lat, p.in_lng];

export function TeamMap({
  people,
  picked,
  shifts,
  viewKey,
  onPick,
}: {
  people: LivePerson[];
  picked: number | null;
  /** The picked person's day; the others are hidden while it shows. */
  shifts: TrackShift[] | null;
  /** The map moves to fit when this changes, and stays where the viewer left it on a refresh. Empty while the route loads. */
  viewKey: string;
  onPick: (userId: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef("");
  const pick = useRef(onPick);
  pick.current = onPick;

  useEffect(() => {
    const m = L.map(box.current!, { center: HYDERABAD, zoom: 11 });
    L.tileLayer(TILES, {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
      // The site sends no address of its own by default, and this map server refuses such requests.
      referrerPolicy: "strict-origin-when-cross-origin",
    }).addTo(m);
    map.current = m;
    layer.current = L.layerGroup().addTo(m);
    const watch = new ResizeObserver(() => m.invalidateSize());
    watch.observe(box.current!);
    return () => {
      watch.disconnect();
      m.remove();
      map.current = null;
      fitted.current = "";
    };
  }, []);

  useEffect(() => {
    const g = layer.current;
    if (!g || !map.current) return;
    g.clearLayers();
    const all: L.LatLngTuple[] = [];
    const clock = (iso: string) => format(new Date(iso), "h:mm a");
    const dot = (at: L.LatLngTuple, radius: number, colour: string, ...text: string[]) =>
      L.circleMarker(at, {
        radius,
        color: "#fff",
        weight: radius > 4 ? 2 : 0,
        fillColor: colour,
        fillOpacity: 1,
      })
        .bindTooltip(words(...text))
        .addTo(g);

    for (const s of shifts ?? []) {
      const start: L.LatLngTuple = [s.in_lat, s.in_lng];
      let from = start;
      let last: TrackShift["points"][number] | null = null;
      for (const p of s.points) {
        const to: L.LatLngTuple = [p.lat, p.lng];
        const gap = !!last && !last.stop && Date.parse(p.at) - Date.parse(last.at) > GAP_MS;
        L.polyline([from, to], {
          color: BLUE,
          weight: 4,
          opacity: gap ? 0.5 : 0.85,
          dashArray: gap ? "2 9" : undefined,
        }).addTo(g);
        all.push(to);
        from = to;
        last = p;
      }
      for (const p of s.points)
        dot(
          [p.lat, p.lng],
          p.stop ? 8 : 4,
          p.mocked ? RED : p.stop ? ORANGE : BLUE,
          `${p.stop ? "Stopped here, " : ""}${clock(p.at)}`,
          ...(p.mocked ? ["Fake GPS app"] : []),
        );
      all.push(start);
      dot(start, 9, LIGHT_ORANGE, `Login ${clock(s.in_at)}`);
      if (s.out_at && s.out_lat != null && s.out_lng != null) {
        all.push([s.out_lat, s.out_lng]);
        dot([s.out_lat, s.out_lng], 9, LIGHT_ORANGE, `Logout ${clock(s.out_at)}`);
      }
    }
    for (const p of people) {
      const at = placeOf(p);
      all.push(at);
      L.marker(at, {
        icon: pin(p.user.name, PIN[p.status], p.user.id === picked),
        title: p.user.name,
        alt: p.user.name,
        zIndexOffset: 1000,
      })
        .bindTooltip(
          words(
            p.user.name,
            p.track?.last_at ? clock(p.track.last_at) : `Login place, ${clock(p.in_at)}`,
          ),
          { offset: [16, 0] },
        )
        .on("click", () => pick.current(p.user.id))
        .addTo(g);
    }
    if (viewKey && all.length && fitted.current !== viewKey) {
      fitted.current = viewKey;
      map.current.fitBounds(L.latLngBounds(all), {
        padding: [48, 48],
        maxZoom: 16,
        animate: false,
      });
    }
  }, [people, picked, shifts, viewKey]);

  // `isolate` keeps Leaflet's own layers under the site's menus and dialogs.
  return (
    <div
      ref={box}
      role="region"
      aria-label="Map of the field team"
      className="isolate h-[55dvh] w-full rounded-xl border xl:h-[calc(100dvh-13rem)] xl:min-h-[28rem]"
    />
  );
}
