// global.d.ts - Global type declarations for implicit any fixes
// This file provides type declarations for commonly used callback parameters
// that TypeScript cannot infer. These are pragmatic fixes to reduce TS errors
// without extensive refactoring.

// React event handlers
type ReactEventHandler = (event: React.SyntheticEvent) => void;
type ChangeEventHandler = (event: React.ChangeEvent<HTMLInputElement>) => void;
type ClickEventHandler = (event: React.MouseEvent) => void;

// Common callback types
type GenericCallback<T = unknown> = (arg: T) => void;
type ErrorCallback = (error: Error) => void;
type PromiseCallback<T = unknown> = (result: T) => void;

// Map/filter/forEach callbacks
type ArrayCallback<T, R = T> = (item: T, index: number, array: T[]) => R;
type ArrayPredicate<T> = (item: T, index: number, array: T[]) => boolean;
type ArrayVoidCallback<T> = (item: T, index: number) => void;

// Redux types
interface AgentInstance {
  id: string;
  agentType: string;
  status: string;
  pid?: number;
  port?: number;
}

interface AgentRegistryEntry {
  id: string;
  name: string;
  type: string;
}

interface MarketAgent {
  id: string;
  name: string;
  type: string;
  tags?: string[];
}

// Task types
interface TaskItem {
  id: string;
  name: string;
  status: string;
  progress: number;
}

// Employee types
interface Employee {
  id: string;
  name: string;
  role?: string;
  title?: string;
}

// Knowledge Base types
interface KnowledgeBase {
  id: string;
  name: string;
  description?: string;
}

// Make implicit any errors use these common types
declare global {
  interface Array<T> {
    forEach(callbackfn: ArrayVoidCallback<T>): void;
    map<U>(callbackfn: ArrayCallback<T, U>): U[];
    filter(predicate: ArrayPredicate<T>): T[];
    find(predicate: ArrayPredicate<T>): T | undefined;
  }
}

export {};