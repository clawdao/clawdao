import React from 'react';
import { getBezierPath, type EdgeProps } from '@xyflow/react';
import type { EdgeType, OrgEdgeData } from '../types';
import { getEdgeTypeConfig } from '../constants';

export const OrgEdgeComponent: React.FC<EdgeProps> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}) => {
  const edgeId: string = id ?? '';
  const edgeType: EdgeType = edgeId.startsWith('hierarchy')
    ? 'hierarchy'
    : edgeId.startsWith('collaborate')
      ? 'collaborate'
      : edgeId.startsWith('escalate')
        ? 'escalate'
        : 'consult';

  const config = getEdgeTypeConfig(edgeType);
  const edgeData = (data ?? {}) as OrgEdgeData;

  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  });

  return (
    <g>
      <path
        d={path}
        fill="none"
        stroke={config.color}
        strokeWidth={2}
        strokeDasharray={config.style === 'dashed' ? '5,5' : 'none'}
        className={config.style === 'dashed' ? 'animate-pulse' : ''}
        style={{
          markerEnd: `url(#arrowhead-${config.type})`,
        }}
      />

      <defs>
        <marker
          id={`arrowhead-${config.type}`}
          markerWidth="10"
          markerHeight="7"
          refX="9"
          refY="3.5"
          orient="auto"
        >
          <polygon points="0 0, 10 3.5, 0 7" fill={config.color} />
        </marker>
      </defs>

      {edgeData.label && (
        <g transform={`translate(${labelX}, ${labelY})`}>
          <rect
            x="-30"
            y="-10"
            width="60"
            height="20"
            rx="10"
            fill="white"
            stroke={config.color}
            strokeWidth={1}
          />
          <text
            textAnchor="middle"
            dominantBaseline="middle"
            style={{
              fontSize: '11px',
              fill: config.color,
              fontWeight: 500,
            }}
          >
            {edgeData.label}
          </text>
        </g>
      )}
    </g>
  );
};

export default OrgEdgeComponent;
