import { apiClient, apiFetch } from "./client";
import type { TrackStatus } from "./tracking";

/** Login and logout of field staff, each with a photo, the place and the time (change list 2026-12-22). */

export interface AttendanceEntry {
  id: number;
  user_id: number;
  user: { id: number; name: string; role: string };
  /** The India-time day of the login, yyyy-MM-dd. */
  day: string;
  status: "OPEN" | "DONE" | "NO_LOGOUT";
  in_at: string;
  in_lat: number;
  in_lng: number;
  in_accuracy_m: number | null;
  in_address: string | null;
  out_at: string | null;
  out_lat: number | null;
  out_lng: number | null;
  out_accuracy_m: number | null;
  out_address: string | null;
  minutes: number | null;
  reviewed_at: string | null;
  reviewer: { id: number; name: string } | null;
  review_note: string | null;
  out_corrected: boolean;
  in_photo: boolean;
  out_photo: boolean;
}

export const fetchMyAttendance = (month: string) =>
  apiFetch<{
    month: string;
    today: string;
    open: AttendanceEntry | null;
    entries: AttendanceEntry[];
    /** Whether the phone is sending its location; null when not logged in. */
    tracking: TrackStatus | null;
  }>("/attendance/mine", { params: { month } });

export const fetchAttendance = (month: string) =>
  apiFetch<{
    month: string;
    today: string;
    entries: AttendanceEntry[];
    people: { id: number; name: string; role: string }[];
    /** Every login still without a logout, from any month, oldest first. */
    missed: AttendanceEntry[];
  }>("/attendance", { params: { month } });

export const stampAttendance = (way: "in" | "out", photo: Blob, place: { lat: number; lng: number; accuracy: number }) =>
  apiFetch<{ entry: AttendanceEntry }>(`/attendance/${way}`, {
    method: "POST",
    data: photo,
    headers: { "Content-Type": photo.type || "image/jpeg", "X-Place": JSON.stringify(place) },
  });

export const attendanceAddress = (lat: number, lng: number) =>
  apiFetch<{ address: string | null; area: string | null }>("/attendance/address", { params: { lat, lng } });

export const reviewAttendance = (id: number, data: { out_at?: string; note?: string }) =>
  apiFetch<{ entry: AttendanceEntry }>(`/attendance/${id}/review`, { method: "POST", data });

export const attendancePhotoUrl = (id: number, kind: "in" | "out") => `${apiClient.defaults.baseURL}/attendance/${id}/photo/${kind}`;
