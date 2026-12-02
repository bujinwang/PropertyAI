/**
 * Minimal ambient typings for packages that are imported by dashboard source
 * files but are not part of the dashboard's dependency graph (legacy imports
 * left over from the server-side prototype).
 *
 * They are declared here instead of installing the packages so that the
 * dependency graph / lockfile stays untouched. Each declaration mirrors only
 * the surface the dashboard actually uses. Files that consume them are
 * long-tail components that are not mounted by the app shell; adding a real
 * dependency needs a product decision, not a type sweep.
 */

declare module 'react-dnd' {
  import type { FC, ReactNode } from 'react';

  export interface XYCoord {
    x: number;
    y: number;
  }

  export interface DragSourceMonitor {
    isDragging(): boolean;
    getItem<T = unknown>(): T | null;
    getClientOffset(): XYCoord | null;
  }

  export interface DropTargetMonitor {
    isOver(options?: { shallow?: boolean }): boolean;
    canDrop(): boolean;
    getItem<T = unknown>(): T | null;
    getClientOffset(): XYCoord | null;
  }

  /** Connector returned by `useDrag`/`useDrop`; assignable to an element `ref`. */
  export type Connector = (node: HTMLElement | null) => void;

  export interface DragSourceHookSpec<DragObject = unknown> {
    type: string | symbol;
    item?: DragObject | (() => DragObject);
    canDrag?: boolean | ((monitor: DragSourceMonitor) => boolean);
    end?: (item: DragObject, monitor: DragSourceMonitor) => void;
  }

  export interface DropTargetHookSpec<DragObject = unknown> {
    accept: string | symbol | Array<string | symbol>;
    drop?: (item: DragObject, monitor: DropTargetMonitor) => unknown;
    hover?: (item: DragObject, monitor: DropTargetMonitor) => void;
    canDrop?: (item: DragObject, monitor: DropTargetMonitor) => boolean;
  }

  export function useDrag<DragObject = unknown, CollectedProps = unknown>(
    specFactory: () => DragSourceHookSpec<DragObject> & {
      collect?: (monitor: DragSourceMonitor) => CollectedProps;
    },
    deps?: unknown[]
  ): [CollectedProps & { isDragging: boolean }, Connector, Connector];

  export function useDrop<DragObject = unknown, CollectedProps = unknown>(
    specFactory: () => DropTargetHookSpec<DragObject> & {
      collect?: (monitor: DropTargetMonitor) => CollectedProps;
    },
    deps?: unknown[]
  ): [CollectedProps & { isOver: boolean }, Connector, Connector];

  export const DndProvider: FC<{ backend: unknown; children?: ReactNode }>;
}

declare module 'react-dnd-html5-backend' {
  export const HTML5Backend: unknown;
}

declare module 'lucide-react' {
  import type { ComponentType, SVGProps } from 'react';

  export type LucideIcon = ComponentType<
    SVGProps<SVGSVGElement> & { size?: number | string }
  >;

  export const Activity: LucideIcon;
  export const AlertCircle: LucideIcon;
  export const AlertTriangle: LucideIcon;
  export const BarChart3: LucideIcon;
  export const Calendar: LucideIcon;
  export const CheckCircle: LucideIcon;
  export const Clock: LucideIcon;
  export const Download: LucideIcon;
  export const Eye: LucideIcon;
  export const Filter: LucideIcon;
  export const MessageSquare: LucideIcon;
  export const MousePointer: LucideIcon;
  export const PieChart: LucideIcon;
  export const RefreshCw: LucideIcon;
  export const Send: LucideIcon;
  export const Star: LucideIcon;
  export const TrendingUp: LucideIcon;
  export const Users: LucideIcon;
  export const X: LucideIcon;
}

declare module '@tensorflow/tfjs-node' {
  export interface Tensor {
    dot(other: Tensor): Tensor;
    div(other: Tensor): Tensor;
    mul(other: Tensor): Tensor;
    square(): Tensor;
    sum(): Tensor;
    sqrt(): Tensor;
    dataSync(): Float32Array;
  }

  export function tensor(values: number[]): Tensor;
  export function tidy<T>(fn: () => T): T;
}
