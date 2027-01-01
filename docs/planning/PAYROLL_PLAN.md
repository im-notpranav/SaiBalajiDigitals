# Payroll plan (owner, 2026-12-30)

Every salary is worked out from attendance inside the app. The migration `20270223000000_payroll` and
the application changes belong together. Since 2027-01-01 payroll has no attendance of its own: it
reads the same days as the Attendance page.

## Salary

- The Admin sets one monthly salary per employee, with the month it starts from.
- One day is the salary divided by 30, in every month. Sundays and public holidays are never cut.
- One casual leave a month is paid (a setting). One not used is lost. Every further missed weekday
  cuts one day, approved leave included; a half day cuts half.
- Absent on every working day of the month: no salary. Someone who joins or leaves in the month is
  paid for the days on the staff.
- Added: approved overtime at an hourly rate, a change by the Admin with a reason.
- Taken off: advances paid and not yet cut, and the monthly loan cut.

Worked example, kept as a test: salary 30,000; 3 weekdays and 1 half day missed (3.5 less 1 leave is
2.5 days, 2,500); overtime 10 hours at 100 (1,000); advance 3,000; 40,000 owed, cut 5,000.
Net 20,500, and 35,000 is still owed.

### Loan cut by total owed

| Owed | Cut a month |
| --- | --- |
| Under 10,000 | 2,000 |
| 10,000 to 30,000 | 3,000 |
| Up to 50,000 | 5,000 |
| Up to 80,000 | 8,000 |
| Up to 1,00,000 | 10,000 |
| Up to 2,00,000 | 20,000 |
| Above 2,00,000 | 25,000 |

The last cut is never more than what is owed.

## The days

A payroll month is an attendance month: January 2027 is 21 December to 20 January. In the tables it
is kept under its first of the month.

`services/staff-days.ts` is the one calculation of a day, for the Attendance page, every calendar and
payroll. With `payroll: true` it lists everyone on payroll, CSMs too, also those of whom nothing is
known. What payroll makes of a day is `countDays` in `services/payroll.ts`:

- Punches, phone logins, approved leave and the Admin's corrections decide the day.
- A working day with only a night's overtime is a missed day; the overtime is paid if approved.
- A working day that says nothing is blank, and payroll cannot be sent while there is one. The blanks
  are on the To Fix tab of Attendance. Cost Control asks there to count them as work or leave, and the
  Admin approves; what the Admin enters counts at once.
- Days before the office machines sent their first punch are paid in full, with a note on the row.
- Today counts once it says something.

Once a month is approved, corrections, leave and overtime of its days can no longer change. The Admin
can open it again while nobody is paid.

Somebody who punches on the office machine and has no CRM account cannot be paid here. Their names are
shown on the month.

## Month

1. Cost Control clears the blanks and sends the month. Employees see a draft payslip and can ask about it.
2. The Admin answers, changes pay with a reason, and approves. Payslips are made and stop changing.
3. The Accountant downloads payslips; Cost Control records each salary paid and its bank.

No PF, ESI or Professional Tax. The first month is January 2027 (a setting).

## CSMs

- The salary of a CSM with a target is the one on CSM Targets, set by the Super Admin, and cannot be
  typed in payroll. Without a target it is typed like any other.
- The incentive is paid separately: the Admin marks it paid on CSM Targets (owner, 2026-12-30). It is
  never added to the salary.

## Overtime rate

The Admin sets a rate an hour for Pasters, Helpers and Drivers, and one for everyone else. A person's
own rate comes before these. Without a rate approved overtime adds nothing, and the row says so.

## Not settled

- Payment requests also have the categories Salary Advance and Salary Amount. One paid there is not
  cut from salary by payroll; the row says how much it was.
