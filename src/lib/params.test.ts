import { describe, expect, it } from "vitest";
import { apiParams, cleanParams, hasParams, mergeParams } from "./params";
import { parseSchema, prettyJson, responseFormat, schemaActive } from "./schema";
import { validateConfig } from "./storage";

describe("parametri del modello", () => {
  it("cleanParams tiene i valori validi e segnala gli altri", () => {
    const { params, errors } = cleanParams({
      temperature: 0.7, topP: 1.5, topK: 40, minP: 0.05, repeatLastN: -1, maxTokens: 2.5, seed: "1", repeatPenalty: 1.1, altro: 3,
    });
    expect(params).toEqual({ temperature: 0.7, topK: 40, minP: 0.05, repeatLastN: -1, repeatPenalty: 1.1 });
    expect(errors).toEqual([
      "«modelParams.topP» deve essere un numero tra 0 e 1.",
      "«modelParams.maxTokens» deve essere un numero intero maggiore o uguale a 1.",
      "«modelParams.seed» deve essere un numero intero.",
    ]);
    expect(cleanParams({ repeatLastN: -2 }).errors).toHaveLength(1);
    expect(cleanParams([]).errors).toEqual(["«modelParams» deve essere un oggetto."]);
  });

  it("i valori della chat prevalgono campo per campo", () => {
    expect(mergeParams({ temperature: 0.2, topK: 20 }, { temperature: 0.9 })).toEqual({ temperature: 0.9, topK: 20 });
    expect(mergeParams(undefined, undefined)).toEqual({});
  });

  it("apiParams usa i nomi dell'API", () => {
    expect(apiParams({ topP: 0.9, frequencyPenalty: 0.5, repeatLastN: 64, maxTokens: 100 }))
      .toEqual({ top_p: 0.9, frequency_penalty: 0.5, repeat_last_n: 64, max_tokens: 100 });
    expect(apiParams({})).toBeUndefined();
    expect(hasParams({})).toBe(false);
    expect(hasParams({ seed: 0 })).toBe(true);
  });

  it("validateConfig legge modelParams", () => {
    const { config, errors } = validateConfig({ modelParams: { temperature: 3, topK: 10 } });
    expect(config.modelParams).toEqual({ topK: 10 });
    expect(errors).toEqual(["«modelParams.temperature» deve essere un numero tra 0 e 2."]);
  });
});

describe("JSON Schema", () => {
  const schema = { name: "risposta", text: '{"type":"object","properties":{"a":{"type":"string"}}}' };

  it("parseSchema accetta solo oggetti JSON e nomi validi", () => {
    expect(parseSchema(schema)).toEqual({ schema: { type: "object", properties: { a: { type: "string" } } } });
    expect("error" in parseSchema({ ...schema, text: "{rotto" })).toBe(true);
    expect(parseSchema({ ...schema, text: "[1]" })).toEqual({ error: "Lo schema deve essere un oggetto JSON ({ … })." });
    expect("error" in parseSchema({ ...schema, name: "con spazi" })).toBe(true);
  });

  it("responseFormat produce il formato Structured Outputs", () => {
    expect(responseFormat(schema)).toEqual({
      type: "json_schema",
      json_schema: { name: "risposta", schema: { type: "object", properties: { a: { type: "string" } } }, strict: true },
    });
    expect(() => responseFormat({ ...schema, text: "no" })).toThrow(/JSON Schema della chat non è valido/);
  });

  it("schema vuoto = nessuno schema; JSON rientrato nella risposta", () => {
    expect(schemaActive({ ...schema, text: "  " })).toBe(false);
    expect(schemaActive(undefined)).toBe(false);
    expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyJson("non json")).toBe("non json");
  });
});
