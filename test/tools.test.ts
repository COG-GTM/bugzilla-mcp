import assert from "node:assert/strict";
import test from "node:test";
import { BugzillaClient } from "../src/bugzilla.ts";
import { z } from "zod";
import {
  customFieldsSchema,
  listProducts,
  mergeCustomFields,
  strictInputSchema,
} from "../src/tools.ts";

test("strict input schemas reject unknown argument keys", () => {
  const schema = strictInputSchema({
    id_or_alias: z.string(),
    cc: z.object({ add: z.array(z.string()).optional() }).optional(),
  });

  const valid = schema.safeParse({
    id_or_alias: "16",
    cc: { add: ["bob.qa@corp.example"] },
  });
  assert.equal(valid.success, true);

  const invalid = schema.safeParse({
    id_or_alias: "16",
    cc_add: ["bob.qa@corp.example"],
  });
  assert.equal(invalid.success, false);
  if (!invalid.success) {
    assert.match(
      invalid.error.issues[0]?.message ?? "",
      /Unrecognized key\(s\) in object: 'cc_add'/,
    );
  }
});

test("custom fields accept supported values and reject invalid keys", () => {
  const valid = customFieldsSchema.safeParse({
    cf_severity_class: "Sev1-Critical",
    cf_impact_score: 4,
    cf_customer_visible: true,
    cf_related_values: ["one", 2, true],
  });
  assert.equal(valid.success, true);

  const invalid = customFieldsSchema.safeParse({
    "severity-class": "Sev1-Critical",
  });
  assert.equal(invalid.success, false);
  if (!invalid.success) {
    assert.match(
      invalid.error.issues[0]?.message ?? "",
      /Invalid custom field key "severity-class"/,
    );
  }
});

test("custom fields merge without overriding explicitly typed fields", () => {
  assert.deepEqual(
    mergeCustomFields(
      { cf_severity_class: "Sev1-Critical", cf_limit: 10 },
      { limit: 20, offset: 0 },
    ),
    {
      cf_severity_class: "Sev1-Critical",
      cf_limit: 10,
      limit: 20,
      offset: 0,
    },
  );
  assert.deepEqual(mergeCustomFields({}, { limit: 20, offset: 0 }), {
    limit: 20,
    offset: 0,
  });
});

test("Bugzilla queries serialize custom-field arrays as repeated parameters", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify({ bugs: [] }), {
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const client = new BugzillaClient({
      baseUrl: "https://bugzilla.example.test",
      apiKey: "test-key",
      authStyle: "query",
    });
    await client.get("/bug", {
      cf_severity_class: ["Sev1-Critical", "Sev2-High"],
      limit: 20,
      offset: 0,
    });

    const url = new URL(requestedUrl);
    assert.deepEqual(url.searchParams.getAll("cf_severity_class"), [
      "Sev1-Critical",
      "Sev2-High",
    ]);
    assert.equal(url.searchParams.get("limit"), "20");
    assert.equal(url.searchParams.get("offset"), "0");
    assert.equal(url.searchParams.get("api_key"), "test-key");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("list_products fetches one typed product list and sorts it by name code point", async () => {
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requested.push(String(input));
    return new Response(
      JSON.stringify({
        products: [
          { id: 3, name: "Zeta", description: "z", is_active: true },
          { id: 1, name: "Alpha", description: "a", is_active: false },
          { id: 2, name: "Mid", description: "m", is_active: true },
          { id: 5, name: "\u{1F600}", description: "emoji", is_active: true },
          { id: 4, name: "\uFF21", description: "fullwidth A", is_active: true },
        ],
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const client = new BugzillaClient({
      baseUrl: "https://bugzilla.example.test",
      apiKey: "test-key",
    });
    const result = await listProducts(client, "enterable");

    assert.equal(requested.length, 1);
    const url = new URL(requested[0]);
    assert.equal(url.pathname, "/rest/product");
    assert.equal(url.searchParams.get("type"), "enterable");
    assert.equal(url.searchParams.get("include_fields"), "id,name,description,is_active");
    assert.equal(url.searchParams.has("ids"), false);
    assert.deepEqual(
      result.products.map((p) => p.name),
      ["Alpha", "Mid", "Zeta", "\uFF21", "\u{1F600}"],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
