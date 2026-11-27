// Entirely fictional demo documents. Aadhaar/card numbers are checksum-valid test values, not real.

export const SAMPLES: { id: string; label: string; question: string; text: string }[] = [
  {
    id: 'discharge',
    label: 'Hospital discharge summary',
    question: 'Explain my diagnosis and medicines in simple words, and list what I must do this week.',
    text: `SUNRISE MULTISPECIALITY HOSPITAL, CHENNAI
DISCHARGE SUMMARY

Patient Name: Kavya Raghunathan          UHID: SMH-2026-447812
DOB: 09/07/1994   Sex: F                 IP No: IP/26/09921
Address: Flat 4B, Lotus Apartments, 17 Second Cross Street, Besant Nagar, Chennai 600090
Phone: +91 94440 12873    Email: kavya.r94@example.com
Aadhaar: 4821 3907 5611
Next of kin: Suresh Raghunathan (father), 98410 55621

Admitted: 18/11/2026   Discharged: 24/11/2026
Consultant: Dr. Meenakshi Sundaram, MD (Internal Medicine)

Diagnosis:
1. Community-acquired pneumonia, right lower lobe
2. Newly detected Type 2 diabetes mellitus (HbA1c 8.1%)

Course in hospital:
Presented with fever for 5 days, productive cough and breathlessness. Chest X-ray showed right lower zone consolidation. Treated with IV ceftriaxone and oral azithromycin, switched to oral antibiotics on day 4. Blood sugars were persistently high; diabetes educator consulted.

Medicines on discharge:
- Amoxicillin-clavulanate 625 mg, one tablet three times a day for 5 days
- Metformin 500 mg, one tablet twice a day after food
- Paracetamol 650 mg if fever, maximum 4 tablets a day

Advice:
Review in OPD with Dr. Meenakshi Sundaram on 01/12/2026 with fasting and post-meal sugar report. Repeat chest X-ray after 4 weeks. Walk 30 minutes daily, avoid sugary drinks. Return immediately if breathlessness worsens or fever persists beyond 3 days.

Insurance: Star Health policy no. 11/2026/STR/558213, TPA claim ref CLM88213.`,
  },
  {
    id: 'bank',
    label: 'Bank statement (November)',
    question: 'Summarise my spending by category and flag anything unusual.',
    text: `KAVERI CO-OPERATIVE BANK — ACCOUNT STATEMENT
Account holder: Arvind Krishnamurthy
A/c No: 50100234567891     IFSC: KCBK0001234     Branch: T. Nagar, Chennai
PAN: BQKPK4821M   Registered mobile: 98765 43210   Email: arvind.k@example.org
Card linked: 4111 1111 1111 1111
Statement period: 01/11/2026 – 26/11/2026

Date        Description                                   Debit (Rs)   Credit (Rs)   Balance (Rs)
01/11/2026  Opening balance                                                          84,250.00
01/11/2026  SALARY NOV - ZENTRIX SOFTWARE PVT LTD                       1,12,000.00  1,96,250.00
02/11/2026  RENT - UPI to landlord.mohan@okicici             28,000.00                1,68,250.00
03/11/2026  SWIGGY ORDER 8812                                   642.00                1,67,608.00
04/11/2026  BESCOM/TNEB ELECTRICITY BILL                       2,340.00                1,65,268.00
06/11/2026  AMAZON PAY - HEADPHONES                            7,999.00                1,57,269.00
08/11/2026  UPI to priya.lakshmi@oksbi (dinner split)          1,250.00                1,56,019.00
09/11/2026  ZOMATO ORDER 4431                                    518.00                1,55,501.00
11/11/2026  SIP - AXIS BLUECHIP FUND                          10,000.00                1,45,501.00
13/11/2026  PETROL - HP PUMP ADYAR                             3,100.00                1,42,401.00
15/11/2026  NETFLIX SUBSCRIPTION                                 649.00                1,41,752.00
16/11/2026  SWIGGY INSTAMART                                   2,214.00                1,39,538.00
18/11/2026  ATM WDL T NAGAR                                   20,000.00                1,19,538.00
18/11/2026  ATM WDL T NAGAR                                   20,000.00                  99,538.00
19/11/2026  UPI to unknown.merchant77@ybl                     14,999.00                  84,539.00
21/11/2026  LIC PREMIUM POLICY 583920114                       5,600.00                  78,939.00
22/11/2026  SWIGGY ORDER 9920                                    880.00                  78,059.00
24/11/2026  REFUND - AMAZON                                                 7,999.00     86,058.00
25/11/2026  APOLLO PHARMACY                                    1,430.00                  84,628.00

Closing balance: 84,628.00`,
  },
];
