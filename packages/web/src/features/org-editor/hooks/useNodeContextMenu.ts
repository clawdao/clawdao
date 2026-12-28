import { useCallback, useEffect, useState } from 'react';

export interface NodeContextMenuState {
  visible: boolean;
  nodeId: string | null;
  position: { x: number; y: number };
}

const initialState: NodeContextMenuState = {
  visible: false,
  nodeId: null,
  position: { x: 0, y: 0 },
};

/**
 * 轻量级节点右键菜单状态 hook。
 * 复用方式：在画布容器上使用 onContextMenu={open}，并把状态传给 NodeContextMenu。
 */
export function useNodeContextMenu() {
  const [state, setState] = useState<NodeContextMenuState>(initialState);

  const open = useCallback((event: React.MouseEvent, nodeId: string) => {
    event.preventDefault();
    setState({
      visible: true,
      nodeId,
      position: { x: event.clientX, y: event.clientY },
    });
  }, []);

  const close = useCallback(() => {
    setState(initialState);
  }, []);

  useEffect(() => {
    if (!state.visible) return;
    const handleClick = () => close();
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, [state.visible, close]);

  return { state, open, close };
}

export default useNodeContextMenu;
