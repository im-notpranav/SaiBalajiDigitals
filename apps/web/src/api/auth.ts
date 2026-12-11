import { apiClient } from "./client";

export const authApi = {
  login: async (username: string, password: string) => {
    const { data } = await apiClient.post("/auth/login", { username, password });
    return data.user;
  },
  logout: async () => {
    await apiClient.post("/auth/logout");
  },
  /** Combined roles (D16): act in another role the person holds. Answers with the user as now. */
  switchRole: async (role: string) => {
    const { data } = await apiClient.post("/auth/switch-role", { role });
    return data.user;
  },
  getMe: async () => {
    const { data } = await apiClient.get("/auth/me");
    return data.user;
  },
};
