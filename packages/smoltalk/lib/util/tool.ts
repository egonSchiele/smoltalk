import { FunctionDeclaration } from "@google/genai";
import { z } from "zod";
import { validateToolName } from "./util.js";
import { sanitizeJsonSchema } from "./jsonSchema.js";

type OpenAIToolParameters = {
  type: "object";
  properties: Record<string, any>;
  required?: string[];
  additionalProperties?: boolean;
  $defs?: Record<string, unknown>;
};

/** A tool's input as JSON Schema, and the description its schema carries.
 *  Every provider's tool is built from this. `$defs` holds the types a
 *  recursive schema refers to, so a `$ref` never points at nothing. */
function toolInput(schema: z.ZodType): {
  parameters: Omit<OpenAIToolParameters, "additionalProperties"> & { required: string[] };
  description?: string;
} {
  const jsonSchema = sanitizeJsonSchema(schema.toJSONSchema()) as ReturnType<
    z.ZodType["toJSONSchema"]
  >;
  return {
    parameters: {
      type: "object",
      properties: jsonSchema.properties ?? {},
      required: jsonSchema.required ?? [],
      ...(jsonSchema.$defs && { $defs: jsonSchema.$defs }),
    },
    description: jsonSchema.description,
  };
}

type OpenAITool = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: OpenAIToolParameters;
  };
};

export function zodToOpenAITool(
  name: string,
  schema: z.ZodType,
  options: Partial<{
    description?: string;
    strict?: boolean;
  }> = {},
): OpenAITool {
  validateToolName(name);
  const input = toolInput(schema);
  const description = options.description || input.description || "";
  const parameters: OpenAIToolParameters = input.parameters;

  const strict = options?.strict || false;

  /* The additionalProperties field in an OpenAI schema,
  which is based on JSON Schema, controls how the API handles
  properties not explicitly listed in the properties section of an object. 
  By default, additionalProperties is set to true, which allows
  the JSON object to contain any extra properties not defined in the schema.
  */
  parameters.additionalProperties = !strict;

  return {
    type: "function",
    function: {
      name,
      description,
      parameters,
    },
  };
}

export type OpenAIResponsesFunctionTool = {
  type: "function";
  name: string;
  parameters: OpenAIToolParameters;
  strict: boolean;
  description?: string;
};

export function zodToOpenAIResponsesTool(
  name: string,
  schema: z.ZodType,
  options: Partial<{
    description?: string;
    strict?: boolean;
  }> = {},
): OpenAIResponsesFunctionTool {
  validateToolName(name);
  const input = toolInput(schema);
  const strict = options.strict ?? false;
  const tool: OpenAIResponsesFunctionTool = {
    type: "function",
    name,
    parameters: { ...input.parameters, additionalProperties: !strict },
    strict,
  };
  const description = options.description || input.description;
  if (description) {
    tool.description = description;
  }

  return tool;
}

export type AnthropicTool = {
  name: string;
  description?: string;
  input_schema: {
    type: "object";
    properties: Record<string, any>;
    required?: string[];
    $defs?: Record<string, unknown>;
  };
};

export function zodToAnthropicTool(
  name: string,
  schema: z.ZodType,
  options: Partial<{
    description?: string;
  }> = {},
): AnthropicTool {
  validateToolName(name);
  const input = toolInput(schema);
  const tool: AnthropicTool = { name, input_schema: input.parameters };
  const description = options.description || input.description;
  if (description) {
    tool.description = description;
  }

  return tool;
}

/** JSON Schema keywords Google's API does not support. */
const UNSUPPORTED_BY_GOOGLE = ["additionalProperties", "$schema", "strict"];

/** Keywords whose value maps names to schemas. The names are the tool
 *  author's, so a parameter called `strict` is kept. */
const NAMED_SCHEMAS = ["properties", "$defs"];

/**
 * Removes properties that Google's API doesn't support from JSON schemas
 */
function removeUnsupportedProperties<Schema>(schema: Schema): Schema {
  if (Array.isArray(schema)) {
    return schema.map(removeUnsupportedProperties) as Schema;
  }
  if (typeof schema !== "object" || schema === null) {
    return schema;
  }
  const kept = Object.entries(schema).filter(([key]) => !UNSUPPORTED_BY_GOOGLE.includes(key));
  const cleaned = kept.map(([key, value]) => {
    if (!NAMED_SCHEMAS.includes(key)) {
      return [key, removeUnsupportedProperties(value)];
    }
    const named = Object.entries(value).map(([name, sub]) => [name, removeUnsupportedProperties(sub)]);
    return [key, Object.fromEntries(named)];
  });
  return Object.fromEntries(cleaned) as Schema;
}

/**
 * Converts an OpenAI tool definition to a Google FunctionDeclaration format
 *
 * @param openAITool - The tool definition in OpenAI format
 * @returns The tool definition in Google FunctionDeclaration format
 *
 * @example
 * ```ts
 * const openAITool = {
 *   type: "function" as const,
 *   function: {
 *     name: "add",
 *     description: "Adds two numbers together",
 *     parameters: {
 *       type: "object",
 *       properties: {
 *         a: { type: "number", description: "First number" },
 *         b: { type: "number", description: "Second number" }
 *       },
 *       required: ["a", "b"],
 *       additionalProperties: false
 *     }
 *   }
 * };
 *
 * const googleTool = convertOpenAIToolToGoogle(openAITool);
 * // Returns:
 * // {
 * //   name: "add",
 * //   description: "Adds two numbers together",
 * //   parametersJsonSchema: {
 * //     type: "object",
 * //     properties: {
 * //       a: { type: "number", description: "First number" },
 * //       b: { type: "number", description: "Second number" }
 * //     },
 * //     required: ["a", "b"]
 * //   }
 * // }
 * ```
 */
export function openAIToGoogleTool(
  openAITool: OpenAITool,
): FunctionDeclaration {
  return {
    name: openAITool.function.name,
    description: openAITool.function.description,
    parametersJsonSchema: removeUnsupportedProperties(
      openAITool.function.parameters,
    ),
  };
}

export function zodToGoogleTool(
  name: string,
  schema: z.ZodType,
  options: Partial<{
    description?: string;
    strict?: boolean;
  }> = {},
): FunctionDeclaration {
  const openAITool = zodToOpenAITool(name, schema, options);
  return openAIToGoogleTool(openAITool);
}
