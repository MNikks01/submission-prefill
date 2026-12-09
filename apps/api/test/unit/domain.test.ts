import { describe, expect, it } from "vitest";
import { MOTOR_EMAIL, FIRE_EMAIL } from "../../src/dev/samples.js";
import { prefill } from "../../src/modules/insurers/mapping.js";
import { normalize, parseDate, parseRupees, validate } from "../../src/modules/submissions/fields.js";
import { detectLine, extractByRules } from "../../src/modules/submissions/rules.js";

const TODAY = "2026-12-09";

describe("normalisation", () => {
  it("reads Indian dates, amounts, mobiles and registration numbers", () => {
    expect(parseDate("15/01/2027")).toBe("2027-01-15");
    expect(parseDate("31-03-27")).toBe("2027-03-31");
    expect(parseDate("5th Mar 2027")).toBe("2027-03-05");
    expect(parseDate("31/02/2027")).toBeNull();
    expect(parseRupees("Rs. 5.4 lakh")).toBe(540_000);
    expect(parseRupees("₹1.2 cr")).toBe(12_000_000);
    expect(parseRupees("5,40,000/-")).toBe(540_000);
    expect(parseRupees("about five lakh")).toBeNull();
    expect(normalize("mobile", "+91 98765 43210")).toBe("9876543210");
    expect(normalize("mobile", "098765 43210")).toBe("9876543210");
    expect(normalize("registrationNumber", "mh-12 ab 1234")).toBe("MH12AB1234");
    expect(normalize("fuelType", "CNG")).toBe("CNG");
    expect(normalize("claimsLastYear", "Nil")).toBe("0");
    expect(normalize("insuredName", "   ")).toBeNull();
  });

  it("validates what an insurer form would reject", () => {
    const ok = {
      insuredName: "A",
      mobile: "9876543210",
      pincode: "411038",
      registrationNumber: "22BH1234AB",
      make: "Tata",
      model: "Nexon",
      manufactureYear: "2022",
      ncbPercent: "20",
      claimsLastYear: "0",
    };
    expect(validate("motor", ok, TODAY)).toEqual([]);
    const bad = validate(
      "motor",
      { ...ok, mobile: "12345", registrationNumber: "HELLO", ncbPercent: "30", manufactureYear: "1980", model: null },
      TODAY,
    );
    expect(bad.map((i) => i.field)).toEqual(["mobile", "registrationNumber", "model", "manufactureYear", "ncbPercent"]);
    expect(validate("motor", { ...ok, claimsLastYear: "1" }, TODAY)).toEqual([
      { field: "ncbPercent", message: "NCB is lost after a claim: check the NCB or the claims count" },
    ]);
  });
});

describe("rule extractor", () => {
  it("reads a motor renewal email, with the source line for each value", () => {
    const x = extractByRules(MOTOR_EMAIL);
    expect(x.line).toBe("motor");
    expect(x.fields).toMatchObject({
      insuredName: "Rohan Mehta",
      mobile: "9876543210",
      email: "rohan.mehta@example.com",
      pincode: "411038",
      registrationNumber: "MH12AB1234",
      make: "Maruti Suzuki",
      model: "Baleno",
      manufactureYear: "2021",
      fuelType: "Petrol",
      idv: "540000",
      ncbPercent: "25",
      claimsLastYear: "0",
      previousInsurer: "ICICI Lombard",
      previousPolicyExpiry: "2027-01-15",
    });
    expect(x.sources.registrationNumber).toBe("Reg No: MH 12 AB 1234");
    expect(validate("motor", x.fields, TODAY)).toEqual([]);
  });

  it("reads an SME fire email and leaves what it can't find empty", () => {
    const x = extractByRules(FIRE_EMAIL);
    expect(x.line).toBe("sme_fire");
    expect(x.fields).toMatchObject({
      insuredName: "Shree Ganesh Traders",
      mobile: "9123456780",
      pincode: "411026",
      occupancy: "Godown - storage of non-hazardous goods",
      sumInsuredBuilding: "12000000",
      sumInsuredStock: "8500000",
      claimsLast3Years: "0",
      previousPolicyExpiry: "2027-03-31",
      sumInsuredContents: null,
      email: null,
    });
  });

  it("finds unlabelled identifiers in free text and does not guess the line", () => {
    const x = extractByRules("Customer wants a quote for MH14 CX 9087, call him on 98220 11223.");
    expect(x.fields).toMatchObject({ registrationNumber: "MH14CX9087", mobile: "9822011223" });
    expect(detectLine("Please call me back")).toBeNull();
    expect(extractByRules("Please call me back").line).toBeNull();
  });
});

describe("insurer mapping", () => {
  it("formats values the way each insurer form expects and lists required gaps", () => {
    const fields = {
      registrationNumber: "MH12AB1234",
      previousPolicyExpiry: "2027-01-15",
      idv: "540000",
      claimsLastYear: "0",
      variant: null,
    };
    const out = prefill(
      [
        { target: "VehicleRegNo", field: "registrationNumber", format: "as_is", required: true },
        { target: "PrevPolicyEndDate", field: "previousPolicyExpiry", format: "dd/mm/yyyy", required: false },
        { target: "IDV", field: "idv", format: "rupees", required: false },
        { target: "IDV_Lakh", field: "idv", format: "lakh", required: false },
        { target: "ClaimMadeYN", field: "claimsLastYear", format: "Y_N", required: false },
        { target: "Variant", field: "variant", format: "upper", required: true },
      ],
      fields,
    );
    expect(out).toEqual({
      values: [
        { target: "VehicleRegNo", value: "MH12AB1234" },
        { target: "PrevPolicyEndDate", value: "15/01/2027" },
        { target: "IDV", value: "5,40,000" },
        { target: "IDV_Lakh", value: "5.4" },
        { target: "ClaimMadeYN", value: "N" },
      ],
      missing: ["Variant"],
    });
  });
});
