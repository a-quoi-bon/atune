import type { JSXElementConstructor, ReactElement, Key } from './index.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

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

export { Fragment } from './index.js';

export function jsx(type: any, props: any, key?: string): JSX.Element;
export function jsxs(type: any, props: any, key?: string): JSX.Element;
export function jsxDEV(type: any, props: any, key?: string): JSX.Element;
