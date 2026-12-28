/**
 * clawdao-package schema validation
 *
 * Uses TypeBox to define JSON Schemas for each package type
 * and provides a `validatePackage` function.
 */

import { Type } from 'typebox';
import type {
  PackageType,
  ClawdaoPackage,
  SkillPackageContent,
  McpPackageContent,
  PromptPackageContent,
  ProfilePackageContent,
  PackageManifest,
} from './types';

// ── Content schemas ──────────────────────────────────────────────────────────

const SkillContentSchema = Type.Object({
  frontmatter: Type.Object({
    name: Type.String({ minLength: 1 }),
    description: Type.String({ minLength: 1 }),
    parameters: Type.Optional(Type.String()),
  }),
  body: Type.String(),
});

const McpContentSchema = Type.Object({
  transportType: Type.String({ minLength: 1 }),
  command: Type.String({ minLength: 1 }),
  args: Type.Optional(Type.Array(Type.String())),
  env: Type.Optional(Type.Record(Type.String(), Type.String())),
  auth: Type.Optional(
    Type.Object(
      {
        type: Type.String({ minLength: 1 }),
      },
      { additionalProperties: Type.Unknown() },
    ),
  ),
});

const PromptContentSchema = Type.Object({
  template: Type.String({ minLength: 1 }),
  variables: Type.Array(Type.String({ minLength: 1 })),
  category: Type.Optional(Type.String()),
});

const ProfileContentSchema = Type.Object({
  systemPrompt: Type.Optional(Type.String()),
  personality: Type.Optional(Type.String()),
  skills: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  tools: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  mcpServers: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
});

// ── Manifest schema ──────────────────────────────────────────────────────────

const ManifestSchema = Type.Object({
  formatVersion: Type.Number({ minimum: 1, maximum: 1 }),
  type: Type.Union([
    Type.Literal('skill'),
    Type.Literal('mcp'),
    Type.Literal('prompt'),
    Type.Literal('profile'),
  ]),
  id: Type.String({ minLength: 1 }),
  name: Type.String({ minLength: 1 }),
  description: Type.String({ minLength: 1 }),
  version: Type.String({ minLength: 1, pattern: '^\\d+\\.\\d+\\.\\d+$' }),
  author: Type.Optional(Type.String()),
  dependencies: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
});

// ── Root package schema (discriminated union on manifest.type) ───────────────

const PackageSchema = Type.Object({
  manifest: ManifestSchema,
  content: Type.Unknown(),
});

// ── Helpers ──────────────────────────────────────────────────────────────────

/** JSON Schema shape used at runtime — TypeBox's generic type hides `type`/`properties` etc. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TypeBoxSchema = any;

/**
 * Map of content schema validators keyed by package type.
 * Used by validatePackage to pick the correct content validator.
 */
const contentSchemas: Record<PackageType, TypeBoxSchema> = {
  skill: SkillContentSchema,
  mcp: McpContentSchema,
  prompt: PromptContentSchema,
  profile: ProfileContentSchema,
};

// ── Primitive stable-JSON-schema check (no Compiler dependency) ──────────────

/**
 * Lightweight structural check that doesn't depend on TypeBox's Compiler
 * (which may not be available in all bundler setups). Returns an array of
 * error messages (empty = valid).
 *
 * In a production build, replace this with TypeBox's built-in compiler
 * (`Type.Check(schema, value)` via `TypeCompiler.Compile`) for full
 * type-coercion and format validation.
 */
function checkSchema(schema: TypeBoxSchema, value: unknown, path = '$'): string[] {
  const errors: string[] = [];

  if (schema.type === 'object' && schema.properties) {
    if (typeof value !== 'object' || value === null) {
      errors.push(`${path}: expected object, got ${typeof value}`);
      return errors;
    }
    const props = schema.properties as Record<string, TypeBoxSchema>;
    for (const [key, propSchema] of Object.entries(props)) {
      const val = (value as Record<string, unknown>)[key];
      const propPath = `${path}.${key}`;

      if (val === undefined) {
        // Check if the property is required (not optional)
        const requiredList = (schema as { required?: string[] }).required;
        if (requiredList && requiredList.includes(key)) {
          errors.push(`${propPath}: is required`);
        }
        continue;
      }

      // Recurse into nested object schemas
      if (propSchema.type === 'object' && propSchema.properties) {
        errors.push(...checkSchema(propSchema, val, propPath));
        continue;
      }

      // Type checks for leaf nodes
      if (propSchema.type === 'string' && typeof val !== 'string') {
        errors.push(`${propPath}: expected string, got ${typeof val}`);
      } else if (propSchema.type === 'number' && typeof val !== 'number') {
        errors.push(`${propPath}: expected number, got ${typeof val}`);
      } else if (propSchema.type === 'array') {
        if (!Array.isArray(val)) {
          errors.push(`${propPath}: expected array, got ${typeof val}`);
        } else {
          // Validate array items if an items schema is defined
          const items = (propSchema as { items?: TypeBoxSchema }).items;
          if (items) {
            (val as unknown[]).forEach((item, i) => {
              errors.push(...checkSchema(items, item, `${propPath}[${i}]`));
            });
          }
        }
      }

      // String validation — minLength, pattern
      if (propSchema.type === 'string' && typeof val === 'string') {
        const minLen = (propSchema as { minLength?: number }).minLength;
        if (minLen !== undefined && val.length < minLen) {
          errors.push(`${propPath}: minimum length ${minLen}, got ${val.length}`);
        }
        const pattern = (propSchema as { pattern?: string }).pattern;
        if (pattern && !new RegExp(pattern).test(val)) {
          errors.push(`${propPath}: does not match pattern ${pattern}`);
        }
      }

      // Numeric minimum/maximum
      if (typeof val === 'number') {
        const min = (propSchema as { minimum?: number }).minimum;
        const max = (propSchema as { maximum?: number }).maximum;
        if (min !== undefined && val < min) {
          errors.push(`${propPath}: minimum ${min}, got ${val}`);
        }
        if (max !== undefined && val > max) {
          errors.push(`${propPath}: maximum ${max}, got ${val}`);
        }
      }
    }
  }

  if (schema.type === 'array' && Array.isArray(value)) {
    const items = (schema as { items?: TypeBoxSchema }).items;
    if (items) {
      (value as unknown[]).forEach((item, i) => {
        errors.push(...checkSchema(items, item, `${path}[${i}]`));
      });
    }
    return errors;
  }

  // Union handling (discriminated union via literal)
  if (schema.anyOf && Array.isArray(schema.anyOf)) {
    // Try each union member — if any passes, the value is valid for the union
    const anyOfSchemas = schema.anyOf as TypeBoxSchema[];
    const allErrors: string[][] = [];
    for (const member of anyOfSchemas) {
      const memberErrors = checkSchema(member, value, path);
      if (memberErrors.length === 0) {
        return []; // Found a matching member
      }
      allErrors.push(memberErrors);
    }
    // If the schema has a discriminator, fall back to checking "type" field
    const discriminator = (schema as { discriminator?: { propertyName: string } }).discriminator;
    if (discriminator && typeof value === 'object' && value !== null) {
      const typeVal = (value as Record<string, unknown>)[discriminator.propertyName];
      if (typeof typeVal === 'string') {
        for (const member of anyOfSchemas) {
          if (member.properties && typeof member.properties === 'object') {
            const constProp = (member.properties as Record<string, TypeBoxSchema>)[discriminator.propertyName];
            if (constProp && constProp.const === typeVal) {
              return checkSchema(member, value, path);
            }
          }
        }
      }
    }
    errors.push(`${path}: does not match any union member`);
    return errors;
  }

  return errors;
}

// ── Public API ───────────────────────────────────────────────────────────────

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validate a clawdao package structure.
 * Returns `{ valid: boolean; errors: string[] }`.
 */
export function validatePackage(pkg: unknown): ValidationResult {
  if (!pkg || typeof pkg !== 'object') {
    return { valid: false, errors: ['package: expected an object'] };
  }

  const manifest = (pkg as ClawdaoPackage).manifest;
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['manifest: is required'] };
  }

  // Validate manifest
  const manifestErrors = checkSchema(ManifestSchema, manifest, 'manifest');
  if (manifestErrors.length > 0) {
    return { valid: false, errors: manifestErrors };
  }

  // Validate content against the type-specific schema
  const contentType = manifest.type as PackageType;
  const contentSchema = contentSchemas[contentType];
  if (!contentSchema) {
    return { valid: false, errors: [`content: unknown package type "${contentType}"`] };
  }

  const content = (pkg as ClawdaoPackage).content;
  if (content === undefined || content === null) {
    return { valid: false, errors: ['content: is required'] };
  }

  const contentErrors = checkSchema(contentSchema, content, 'content');
  if (contentErrors.length > 0) {
    return { valid: false, errors: contentErrors };
  }

  return { valid: true, errors: [] };
}

/**
 * Type guard: checks if a parsed package has the correct content type.
 */
export function isSkillPackage(pkg: ClawdaoPackage): pkg is ClawdaoPackage & {
  manifest: { type: 'skill' };
  content: SkillPackageContent;
} {
  return pkg.manifest.type === 'skill';
}

export function isMcpPackage(pkg: ClawdaoPackage): pkg is ClawdaoPackage & {
  manifest: { type: 'mcp' };
  content: McpPackageContent;
} {
  return pkg.manifest.type === 'mcp';
}

export function isPromptPackage(pkg: ClawdaoPackage): pkg is ClawdaoPackage & {
  manifest: { type: 'prompt' };
  content: PromptPackageContent;
} {
  return pkg.manifest.type === 'prompt';
}

export function isProfilePackage(pkg: ClawdaoPackage): pkg is ClawdaoPackage & {
  manifest: { type: 'profile' };
  content: ProfilePackageContent;
} {
  return pkg.manifest.type === 'profile';
}
