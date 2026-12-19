// Types of what the tests import from the lending-group seed (walkthrough suite slice 3, issue #1197); the seed itself is plain
// JavaScript run in the browser routes of the walkthrough runner and the recorder.
export declare const LENDING_GROUP: {
  fabricated: boolean;
  business: string;
  owner: string;
  officers: string[];
  branches: string[];
  members: { member_no: string; full_name: string; phone: string; national_id: string }[];
  products: string[];
  loans: { loan_no: string; member_no: string; status: string; principal: number }[];
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export declare function createBook(today?: string): any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export declare function balancesOf(loan: any, today?: string): any;
