/**
 * Ambient types for `react-vertical-timeline-component@4` (no built-in .d.ts).
 *
 * ponytail: only the props we actually use are typed. Add more if/when
 * we surface them.
 */
declare module 'react-vertical-timeline-component' {
  import * as React from 'react';

  export interface VerticalTimelineProps {
    animate?: boolean;
    className?: string;
    layout?: '1-column' | '2-columns' | '1-column-left' | '1-column-right';
    lineColor?: string;
    children?: React.ReactNode;
  }
  export const VerticalTimeline: React.FC<VerticalTimelineProps>;

  export interface VerticalTimelineElementProps {
    children?: React.ReactNode;
    className?: string;
    contentArrowStyle?: React.CSSProperties;
    contentStyle?: React.CSSProperties;
    date?: React.ReactNode;
    dateClassName?: string;
    icon?: React.ReactNode;
    iconClassName?: string;
    iconOnClick?: (e: React.MouseEvent) => void;
    iconStyle?: React.CSSProperties;
    id?: string;
    onTimelineElementClick?: (e: React.MouseEvent) => void;
    position?: '' | 'left' | 'right';
    style?: React.CSSProperties;
    textClassName?: string;
    intersectionObserverProps?: Record<string, unknown>;
    visible?: boolean;
    shadowSize?: 'small' | 'medium' | 'large';
  }
  export const VerticalTimelineElement: React.FC<VerticalTimelineElementProps>;
}