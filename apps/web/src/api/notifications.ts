import { apiClient } from "./client";
import type { Notification } from "@sb-oms/shared-types";

export const fetchMyNotifications = async (): Promise<Notification[]> => {
  const { data } = await apiClient.get<{ notifications: Notification[] }>("/notifications");
  return data.notifications;
};

export const markAllNotificationsRead = async (): Promise<void> => {
  await apiClient.put("/notifications/read-all");
};

/** Marks the notifications the person has just seen in the list (owner, 2026-12-20). */
export const markNotificationsSeen = async (ids: (number | string)[]): Promise<void> => {
  const numeric = ids.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (numeric.length) await apiClient.put("/notifications/read", { ids: numeric });
};

/** Sends this person a test alert, to check alerts reach this device. */
export const sendTestAlert = async (): Promise<void> => {
  await apiClient.post("/notifications/push/test");
};

export const markNotificationRead = async (id: number | string): Promise<void> => {
  await apiClient.put(`/notifications/${id}/read`);
};
