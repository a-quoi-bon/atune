/**
 * Minimal React type stubs for standalone TypeScript IDE checking without npm install.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-empty-object-type */

export type Key = string | number | bigint;

export type ReactNode = string | number | boolean | null | undefined | ReactElement | ReactNode[];

export interface ReactElement {
  type: any;
  props: any;
  key: Key | null;
}

export interface Attributes {
  key?: Key | null;
}

export type PropsWithChildren<P = unknown> = P & { children?: ReactNode };

export interface FunctionComponent<P = {}> {
  (props: P): ReactNode;
}
export type FC<P = {}> = FunctionComponent<P>;
export type JSXElementConstructor<P = any> = (props: P) => ReactNode;

export namespace JSX {
  type ElementType = string | JSXElementConstructor<any>;
  type Element = ReactElement;
  interface IntrinsicElements {
    [tag: string]: any;
  }
  interface IntrinsicAttributes {
    key?: Key | null;
  }
}

export type CSSProperties = Record<string, any>;

export type RefObject<T> = { readonly current: T | null };

export type Dispatch<A> = (value: A) => void;
export type SetStateAction<S> = S | ((prevState: S) => S);

export interface SyntheticEvent<T = Element> {
  target: EventTarget & T;
  currentTarget: EventTarget & T;
  preventDefault(): void;
  stopPropagation(): void;
}

export interface MouseEvent<T = Element> extends SyntheticEvent<T> {
  button: number;
  clientX: number;
  clientY: number;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

export interface KeyboardEvent<T = Element> extends SyntheticEvent<T> {
  key: string;
  code: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

export interface ChangeEvent<T = Element> extends SyntheticEvent<T> {}

export interface FormEvent<T = Element> extends SyntheticEvent<T> {}

export function Fragment(props: { children?: ReactNode }): ReactElement;

export function createElement(type: any, props?: any, ...children: ReactNode[]): ReactElement;

export function useState<S>(initialState: S | (() => S)): [S, Dispatch<SetStateAction<S>>];
export function useEffect(effect: () => void | (() => void), deps?: readonly any[]): void;
export function useLayoutEffect(effect: () => void | (() => void), deps?: readonly any[]): void;
export function useCallback<T extends (...args: any[]) => any>(
  callback: T,
  deps: readonly any[],
): T;
export function useMemo<T>(factory: () => T, deps: readonly any[]): T;
export function useRef<T>(initialValue: T): { current: T };
export function useRef<T>(initialValue: T | null): RefObject<T>;
export function useId(): string;
type AnyActionArg = [] | [any];
type ActionDispatch<A extends AnyActionArg> = (...args: A) => void;
export function useReducer<S, A extends AnyActionArg>(
  reducer: (prevState: S, ...args: A) => S,
  initialState: S,
): [S, ActionDispatch<A>];
export function useReducer<S, I, A extends AnyActionArg>(
  reducer: (prevState: S, ...args: A) => S,
  initialArg: I,
  init: (arg: I) => S,
): [S, ActionDispatch<A>];

declare const React: {
  readonly Fragment: typeof Fragment;
  readonly createElement: typeof createElement;
  readonly useState: typeof useState;
  readonly useEffect: typeof useEffect;
  readonly useLayoutEffect: typeof useLayoutEffect;
  readonly useCallback: typeof useCallback;
  readonly useMemo: typeof useMemo;
  readonly useRef: typeof useRef;
  readonly useId: typeof useId;
  readonly useReducer: typeof useReducer;
};
export default React;
