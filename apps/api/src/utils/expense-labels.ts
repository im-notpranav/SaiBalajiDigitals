/** How a payment request's "Details for Expenses" reads in the Excel files. */
const LABEL: Record<string, string> = {
  GENERAL: "General Expenses",
  SCAFFOLDING: "Scaffolding",
  TRANSPORTATION: "Transportation",
  TRAVELING: "Traveling Expenses",
  SALARY_ADVANCE: "Salary Advance",
  SALARY_AMOUNT: "Salary Amount",
  OTHER: "Others",
  TRAVEL: "Travel",
  MATERIAL: "Material",
  LABOUR: "Labour",
  FOOD: "Food",
  ADVANCE: "Advance",
};

export const expenseLabel = (category: string | null | undefined) => (category ? (LABEL[category] ?? category) : "");
