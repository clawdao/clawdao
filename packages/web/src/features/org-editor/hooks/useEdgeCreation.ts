import { useCallback, useState } from 'react';
import type { EdgeType, OrgEdge } from '../types';

interface UseEdgeCreationReturn {
  selectedEdgeType: EdgeType;
  setSelectedEdgeType: (type: EdgeType) => void;
  createEdge: (source: string, target: string) => OrgEdge;
}

export function useEdgeCreation(): UseEdgeCreationReturn {
  const [selectedEdgeType, setSelectedEdgeType] = useState<EdgeType>('hierarchy');

  const createEdge = useCallback(
    (source: string, target: string): OrgEdge => {
      const edgeLabels: Record<EdgeType, string> = {
        hierarchy: '',
        collaborate: '协作',
        escalate: '升级',
        consult: '咨询',
      };

      return {
        id: `${selectedEdgeType}-${Date.now()}`,
        source,
        target,
        type: selectedEdgeType === 'hierarchy' ? 'hierarchy' : 'custom',
        data: {
          label: selectedEdgeType !== 'hierarchy' ? edgeLabels[selectedEdgeType] : undefined,
        },
      };
    },
    [selectedEdgeType]
  );

  return {
    selectedEdgeType,
    setSelectedEdgeType,
    createEdge,
  };
}