import { apiClient } from "./client";
import type { Notification } from "@sb-oms/shared-types";

export const fetchMyNotifications = async (): Promise<Notification[]> => {
  const { data } = await apiClient.get<{ notifications: Notification[] }>("/notifications");
  return data.notifications;
};

export const markAllNotificationsRead = async (): Promise<void> => {
  await apiClient.put("/notifications/read-all");
};

/** Sends this person a test alert, to check alerts reach this device. */
export const sendTestAlert = async (): Promise<void> => {
  await apiClient.post("/notifications/push/test");
};

export const markNotificationRead = async (id: number | string): Promise<void> => {
  await apiClient.put(`/notifications/${id}/read`);
};
