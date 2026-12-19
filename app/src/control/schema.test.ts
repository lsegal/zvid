import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { objectSchema, validateInput } from "./schema.ts";

describe("objectSchema", () => {
  it("omits required when no input is required", () => {
    assert.deepEqual(objectSchema({}), {
      type: "object",
      properties: {},
      additionalProperties: false,
    });
  });

  it("keeps the required list when one is given", () => {
    const schema = objectSchema(
      { name: { type: "string", description: "Name" } },
      ["name"],
    );
    assert.deepEqual(schema.required, ["name"]);
  });
});

describe("validateInput", () => {
  const schema = objectSchema(
    {
      mode: {
        type: "string",
        description: "Mode",
        enum: ["fast", "slow"],
      },
      name: { type: "string", description: "Name", minLength: 1 },
      label: { type: "string", description: "Label" },
      enabled: { type: "boolean", description: "Enabled" },
      count: {
        type: "integer",
        description: "Count",
        minimum: 0,
        maximum: 10,
      },
      gain: { type: "number", description: "Gain", exclusiveMinimum: 0 },
      level: { type: "number", description: "Level" },
      value: { type: ["number", "string"], description: "Value" },
    },
    ["name"],
  );

  it("accepts valid input", () => {
    assert.deepEqual(
      validateInput(schema, {
        mode: "fast",
        name: "a",
        label: "",
        enabled: false,
        count: 10,
        gain: 0.5,
        level: -3,
        value: "red",
      }),
      [],
    );
    assert.deepEqual(validateInput(schema, { name: "a", value: 2 }), []);
  });

  it("treats a missing input as an empty object", () => {
    assert.deepEqual(validateInput(objectSchema({}), undefined), []);
    assert.deepEqual(validateInput(objectSchema({}), null), []);
    assert.deepEqual(validateInput(schema, undefined), ['"name" is required.']);
  });

  it("rejects input that is not an object", () => {
    assert.deepEqual(validateInput(schema, [1]), [
      "The input must be an object, not array.",
    ]);
    assert.deepEqual(validateInput(schema, "text"), [
      "The input must be an object, not string.",
    ]);
    assert.deepEqual(validateInput(schema, 3), [
      "The input must be an object, not number.",
    ]);
  });

  it("skips properties that are present but undefined", () => {
    assert.deepEqual(
      validateInput(schema, { name: "a", count: undefined }),
      [],
    );
  });

  it("reports unknown inputs with the known names", () => {
    assert.deepEqual(
      validateInput(
        objectSchema({ a: { type: "boolean", description: "A" } }),
        { b: 1 },
      ),
      ['"b" is not an input of this command; it takes "a".'],
    );
    assert.deepEqual(validateInput(objectSchema({}), { b: 1 }), [
      '"b" is not an input of this command; it takes none.',
    ]);
  });

  it("rejects strings outside the enum", () => {
    assert.deepEqual(validateInput(schema, { name: "a", mode: "medium" }), [
      '"mode" must be one of "fast", "slow".',
    ]);
  });

  it("rejects strings shorter than minLength", () => {
    assert.deepEqual(validateInput(schema, { name: "" }), [
      '"name" must not be empty.',
    ]);
  });

  it("rejects non-string values for string inputs", () => {
    assert.deepEqual(validateInput(schema, { name: null }), [
      '"name" must be a string, not null.',
    ]);
  });

  it("rejects non-boolean values for boolean inputs", () => {
    assert.deepEqual(validateInput(schema, { name: "a", enabled: "yes" }), [
      '"enabled" must be a boolean, not string.',
    ]);
  });

  it("rejects non-finite or non-number values for number inputs", () => {
    assert.deepEqual(validateInput(schema, { name: "a", level: "1" }), [
      '"level" must be a finite number, not string.',
    ]);
    assert.deepEqual(
      validateInput(schema, { name: "a", level: Number.POSITIVE_INFINITY }),
      ['"level" must be a finite number, not number.'],
    );
    assert.deepEqual(validateInput(schema, { name: "a", level: Number.NaN }), [
      '"level" must be a finite number, not number.',
    ]);
  });

  it("rejects fractional values for integer inputs", () => {
    assert.deepEqual(validateInput(schema, { name: "a", count: 1.5 }), [
      '"count" must be a whole number.',
    ]);
  });

  it("enforces minimum and maximum", () => {
    assert.deepEqual(validateInput(schema, { name: "a", count: -1 }), [
      '"count" must be at least 0.',
    ]);
    assert.deepEqual(validateInput(schema, { name: "a", count: 11 }), [
      '"count" must be at most 10.',
    ]);
  });

  it("enforces exclusiveMinimum", () => {
    assert.deepEqual(validateInput(schema, { name: "a", gain: 0 }), [
      '"gain" must be greater than 0.',
    ]);
    assert.deepEqual(validateInput(schema, { name: "a", gain: -1 }), [
      '"gain" must be greater than 0.',
    ]);
  });

  it("rejects values that are neither numbers nor strings for parameter inputs", () => {
    assert.deepEqual(validateInput(schema, { name: "a", value: true }), [
      '"value" must be a number or a string, not boolean.',
    ]);
    assert.deepEqual(validateInput(schema, { name: "a", value: Number.NaN }), [
      '"value" must be a number or a string, not number.',
    ]);
    assert.deepEqual(validateInput(schema, { name: "a", value: {} }), [
      '"value" must be a number or a string, not object.',
    ]);
  });

  it("reports every problem at once", () => {
    assert.deepEqual(
      validateInput(schema, { mode: "x", enabled: 1, extra: true }),
      [
        '"name" is required.',
        '"mode" must be one of "fast", "slow".',
        '"enabled" must be a boolean, not number.',
        '"extra" is not an input of this command; it takes "mode", "name", "label", "enabled", "count", "gain", "level", "value".',
      ],
    );
  });
});
