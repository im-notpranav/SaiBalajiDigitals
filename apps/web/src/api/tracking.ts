import { apiFetch } from "./client";

/** Location of field staff while they are logged in (2026-12-24). */

export type TrackStatus =
  "NOT_STARTED" | "MOVING" | "STILL" | "LOCATION_OFF" | "NO_SIGNAL" | "ENDED";

export interface LivePerson {
  id: number;
  kind: "DUTY" | "OVERTIME";
  /** The India-time day of the login, yyyy-MM-dd. */
  day: string;
  in_at: string;
  in_lat: number;
  in_lng: number;
  user: { id: number; name: string; role: string; phone: string | null };
  status: TrackStatus;
  track: {
    last_seen_at: string | null;
    battery_pct: number | null;
    charging: boolean | null;
    power_saver: boolean | null;
    device: string | null;
    last_at: string | null;
    last_lat: number | null;
    last_lng: number | null;
    last_accuracy_m: number | null;
  } | null;
}

export interface TrackShift {
  id: number;
  kind: "DUTY" | "OVERTIME";
  status: "OPEN" | "DONE" | "NO_LOGOUT";
  in_at: string;
  in_lat: number;
  in_lng: number;
  in_address: string | null;
  out_at: string | null;
  out_lat: number | null;
  out_lng: number | null;
  out_address: string | null;
  device: string | null;
  points: {
    at: string;
    lat: number;
    lng: number;
    accuracy_m: number | null;
    stop: boolean;
    mocked: boolean;
  }[];
}

export const fetchTrackCode = () =>
  apiFetch<{ code: string }>("/attendance/track/code", { method: "POST" });

export const fetchLiveTeam = () =>
  apiFetch<{ now: string; today: string; people: LivePerson[] }>("/tracking/live");

export const fetchTrackPeople = () =>
  apiFetch<{ people: { id: number; name: string }[] }>("/tracking/people");

export const fetchDayRoute = (user_id: number, day: string) =>
  apiFetch<{ day: string; shifts: TrackShift[] }>("/tracking/route", { params: { user_id, day } });
