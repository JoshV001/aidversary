import { describe, expect, it } from "vitest";
import { mapDatabaseError } from "../src/errors";

function prismaError(name: string, message: string, code?: string): Error {
  return Object.assign(new Error(message), { name, code });
}

describe("mapDatabaseError", () => {
  it("maps malformed uuid lookups to 404", () => {
    const error = prismaError("PrismaClientKnownRequestError", "Inconsistent column data: Error creating UUID, invalid group count", "P2023");
    expect(mapDatabaseError(error)).toMatchObject({ status: 404, code: "NOT_FOUND" });
    const noCode = prismaError("PrismaClientKnownRequestError", "Error creating UUID, invalid group count: expected 5, found 2");
    expect(mapDatabaseError(noCode)).toMatchObject({ status: 404 });
  });

  it("maps missing rows and unique clashes", () => {
    expect(mapDatabaseError(prismaError("PrismaClientKnownRequestError", "x", "P2025"))).toMatchObject({ status: 404 });
    expect(mapDatabaseError(prismaError("PrismaClientKnownRequestError", "x", "P2002"))).toMatchObject({ status: 409 });
  });

  it("leaves unrelated errors alone", () => {
    expect(mapDatabaseError(new Error("boom"))).toBeNull();
    expect(mapDatabaseError(prismaError("PrismaClientKnownRequestError", "x", "P1001"))).toBeNull();
    expect(mapDatabaseError("nope")).toBeNull();
  });
});
