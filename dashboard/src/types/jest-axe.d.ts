// Minimal local typings for `jest-axe`, which ships JavaScript without
// declarations. Declared here instead of installing `@types/jest-axe` so the
// dashboard's dependency graph (and package-lock) stays untouched.
declare module 'jest-axe' {
  /** Accessibility results returned by `axe()`; intentionally opaque. */
  export interface AxeResults {
    violations: Array<{
      id: string;
      impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
      description: string;
      help: string;
      nodes: unknown[];
    }>;
    passes: unknown[];
    incomplete: unknown[];
    inapplicable: unknown[];
  }

  export function axe(
    html: Element | string,
    options?: Record<string, unknown>
  ): Promise<AxeResults>;

  export const toHaveNoViolations: {
    toHaveNoViolations(results: AxeResults): {
      pass: boolean;
      message(): string;
    };
  };
}
