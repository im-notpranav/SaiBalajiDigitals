/** The words a report is emailed with unless changed. The API has the same: services/email/report-mail.ts. */
export const reportSubject = (report: string) => `SBD BMS reports of ${report}`;
export const reportMessage = (report: string) => `Hello,\n\nPlease find attached the ${report} report from SBD BMS.\n\nPlease check it and tell us if anything needs to be corrected.`;
