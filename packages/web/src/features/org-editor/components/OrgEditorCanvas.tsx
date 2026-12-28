import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import {
  ReactFlow,
  Background,
  MiniMap,
  useNodesState,
  useEdgesState,
  addEdge,
  type Connection,
  type NodeChange,
  type EdgeChange,
} from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { OrgNodeComponent } from './OrgNodeComponent';
import { OrgEdgeComponent } from './OrgEdgeComponent';
import { OrgToolbar } from './OrgToolbar';
import { NodeContextMenu } from './NodeContextMenu';
import { OrgManagerPanel } from './OrgManagerPanel';
import { OrgChatPanel } from './OrgChatPanel';
import { NodeDetailPanel } from './NodeDetailPanel';
import { OrgMonitorPanel } from './OrgMonitorPanel';
import { OrgTaskPanel } from '../../task-center/OrgTaskPanel';
import { useOrgLayout } from '../hooks/useOrgLayout';
import { orgTemplates } from '../data/orgTemplates';
// ⭐ v1.0.32 / plan 071 W4 —— **按模板建真团队**（员工 + 画布 + 编排边）。
import {
  planTeamFromTemplate,
  buildTeamNodes,
  buildTeamEdges,
} from '../data/buildTeamFromTemplate';
import type { OrgNode, OrgEdge, EdgeType } from '../types';
import { useAppDispatch, useAppSelector } from '../../../store/hooks';
import {
  setNodes as setSliceNodes,
  setEdges as setSliceEdges,
  selectNode as selectSliceNode,
  saveCurrentOrg,
  syncNodePosition,
  selectCurrentOrgId,
} from '../../../store/slices/orgEditor.slice';
import { saveCanvasData } from '../../../store/slices/orgEditor.thunks';
import { pushActivity, selectTeamActivities, setOrgStatus, updateNodeStatus } from '../../../store/slices/teamRuntime.slice';
// v1.0.33 / plan 053 §0.2.10：画布默认要显示**当前组织的真实员工**，
// 而不是 orgTemplates[0]（一人公司演示数据）。见下方 bootstrapEmployees。
import { selectAllEmployees, fetchEmployees } from '../../../store/slices/employee.slice';
import { selectCurrentOrg } from '../../../store/slices/org.slice';
import type { Employee } from '@clawdao/shared-types';
import { Modal, message } from 'antd';
import { invoke } from '../../../services/tauri';
import { EmployeePickerModal } from './EmployeePickerModal';
import { useOrgCanvasSave } from '../hooks/useOrgCanvasSave';
import { buildOrgTemplateSnapshot } from '../../../services/marketplace/marketplaceTransfer';
import MarketplacePublishModal from '../../../components/Marketplace/MarketplacePublishModal';
import { useOrgCanvasLoad } from '../hooks/useOrgCanvasLoad';
import { useOrgCanvasBootstrap } from '../hooks/useOrgCanvasBootstrap';
import '@xyflow/react/dist/style.css';
import type { OrgTemplate } from '@clawdao/shared-types';

interface OrgEditorCanvasProps {
  initialNodes?: OrgNode[];
  initialEdges?: OrgEdge[];
  onNodeSelect?: (nodeId: string) => void;
  onNodeEdit?: (nodeId: string) => void;
  onNodeDelete?: (nodeId: string) => void;
}

const nodeTypes = {
  org: OrgNodeComponent,
} as Record<string, any>;

const edgeTypes = {
  custom: OrgEdgeComponent,
} as Record<string, any>;

export const OrgEditorCanvas: React.FC<OrgEditorCanvasProps> = ({
  initialNodes = [],
  initialEdges = [],
  onNodeSelect,
  onNodeEdit,
  onNodeDelete,
}) => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  // v1.0.33：画布要显示当前组织的真实员工
  const employees = useAppSelector(selectAllEmployees);
  const currentOrg = useAppSelector(selectCurrentOrg);
  // 首次进入若员工表没拉过，先拉一次（否则画布永远是空的）
  useEffect(() => {
    if (currentOrg?.id && employees.length === 0) {
      void dispatch(fetchEmployees(currentOrg.id));
    }
  }, [dispatch, currentOrg?.id, employees.length]);
  // ⚠️ 画布「写库 / 读库」必须是**同一个 org id**（2026-10-12 用户实测的真根因）：
  //   · `org.slice.currentOrg.id` = 数据库里的真实组织，`org_canvas_*` 表用的就是它；
  //   · `orgEditor.currentOrgId` = localStorage 本地组织结构（OrgManagerPanel 用），
  //     直接从 CEO 右栏/舞台打开本弹窗时它恒为 `null`。
  //   旧代码「保存用前者、加载用后者」⇒ 加载被 `if (!orgId) return` 短路，
  //   库里的关系永远进不了画布 —— 用户看到的就是「显示已保存 N 个节点/2 条关系，
  //   重开线全没了」（实测 DB 里 2 条边都在，`node_list` 一次都没被调用）。
  const editorOrgId = useAppSelector(selectCurrentOrgId);
  const canvasOrgId = currentOrg?.id ?? editorOrgId ?? undefined;
  const [nodes, setNodes, onNodesChange] = useNodesState<OrgNode>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<OrgEdge>(initialEdges);
  const [selectedEdgeType, setSelectedEdgeType] = useState<EdgeType>('hierarchy');
  const [isLayoutLocked, setIsLayoutLocked] = useState(false);
  const [showOrgManager, setShowOrgManager] = useState(false);
  const [showMonitor, setShowMonitor] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const [showTaskCenter, setShowTaskCenter] = useState(false);
  const [hasChanges, setHasChanges] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [activities, setActivities] = useState<
    Array<{ id: string; title: string; detail?: string; at: string }>
  >([]);
  const { layoutNodes, fitView, zoomIn, zoomOut } = useOrgLayout(nodes, edges);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // v2.5 防抖：节点位置同步（500ms）
  const positionSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPositionsRef = useRef<Map<string, { x: number; y: number }>>(new Map());

  // v2.5 加载画布数据（逻辑见 hooks/useOrgCanvasLoad.ts）
  // ⚠️ 加载完成的标记：异步 loadCanvasData 回来前**不许** bootstrap 抢跑，
  //   否则员工名册会盖掉库里的协作关系（用户实测的第二个症状）。
  const [canvasLoaded, setCanvasLoaded] = useState(false);

  // ⭐ 竞态闸门：加载（异步）没回来前，bootstrap（同步）不许铺员工名册，
  //   否则会盖掉库里的协作关系。
  const handleCanvasLoaded = useCallback((_info: unknown) => {
    setCanvasLoaded(true);
  }, []);

  useOrgCanvasLoad({
    orgId: canvasOrgId,
    dispatch,
    setNodes,
    setEdges,
    onLoaded: handleCanvasLoaded,
  });

  // 面板改的是**员工资料**（NodeDetailPanel 里 dispatch updateEmployee），
  // 画布节点的 name/icon/color 需要跟着变，否则面板改完、画布还是旧显示。
  useEffect(() => {
    if (employees.length === 0) return;
    let changed = false;
    const next = nodes.map((n) => {
      const emp = employees.find((e) => e.id === n.data?.employeeId);
      if (!emp) return n;
      const title = emp.title || emp.roleTitle || '';
      if (
        n.data.name === emp.name &&
        n.data.icon === (emp.icon ?? n.data.icon) &&
        n.data.color === (emp.color ?? n.data.color) &&
        n.data.roleTitle === title
      ) {
        return n;
      }
      changed = true;
      return {
        ...n,
        data: {
          ...n.data,
          name: emp.name,
          roleTitle: title,
          icon: emp.icon ?? n.data.icon,
          color: emp.color ?? n.data.color,
        },
      };
    });
    if (changed) setNodes(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employees, nodes.length]);

  const recordActivity = useCallback(
    (id: string, title: string, detail?: string) => {
      const at = new Date().toLocaleTimeString();
      setActivities((prev) =>
        [
          { id, title, detail, at },
          ...prev,
        ].slice(0, 20),
      );
      dispatch(
        pushActivity({
          id,
          title,
          detail,
          level: 'info',
        }),
      );
    },
    [dispatch],
  );

  useEffect(() => {
    dispatch(setSliceNodes(nodes));
  }, [dispatch, nodes]);

  useEffect(() => {
    dispatch(setSliceEdges(edges));
  }, [dispatch, edges]);

  useEffect(() => {
    dispatch(selectSliceNode(selectedNodeId));
  }, [dispatch, selectedNodeId]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId],
  );

  const teamActivities = useAppSelector(selectTeamActivities);
  const runtimeActivities = useMemo(
    () =>
      teamActivities.slice(0, 20).map((a: typeof teamActivities[number]) => ({
        id: a.id,
        title: a.title,
        detail: a.detail,
        at: new Date(a.at).toLocaleTimeString(),
      })),
    [teamActivities],
  );


  // 处理连线创建
  const onConnect = useCallback(
    (connection: Connection) => {
      const newEdge: OrgEdge = {
        id: `${selectedEdgeType}-${Date.now()}`,
        source: connection.source,
        target: connection.target,
        type: selectedEdgeType === 'hierarchy' ? 'hierarchy' : 'custom',
        data: {
          label: selectedEdgeType === 'hierarchy' ? '' : undefined,
        },
      };
      setEdges((eds) => addEdge(newEdge, eds));
      recordActivity(newEdge.id, `新增 ${selectedEdgeType} 连线`, `${connection.source} → ${connection.target}`);
    },
    [selectedEdgeType, setEdges, recordActivity]
  );

  // 添加节点 → 从当前组织的**真实员工**里选（v1.0.33）
  // ⚠️ 旧实现造的是**假员工**（不写 employees 表）⇒ 一套幽灵员工。详见 EmployeePickerModal。
  const [pickerOpen, setPickerOpen] = useState(false);

  const handleAddNode = useCallback(() => {
    if (employees.length === 0) {
      Modal.warning({
        title: '当前组织还没有员工',
        content:
          '组织编排的节点对应真实员工。请先到「员工」页或 CEO 右栏的' +
          '「员工模板」新建员工，再回到这里安排协作关系。',
      });
      return;
    }
    setPickerOpen(true);
  }, [employees.length]);

  const handlePickEmployee = useCallback((e: Employee) => {
    const newNode: OrgNode = {
      id: `emp-node-${e.id}`,
      type: 'org',
      position: { x: Math.random() * 400 + 100, y: Math.random() * 300 + 100 },
      data: {
        employeeId: e.id, // ⭐ 真实 id —— 详情面板才查得到真字段
        name: e.name,
        roleTitle: e.title || e.roleTitle || e.role,
        icon: e.icon || '👤',
        color: e.color || '#3B82F6',
        status: 'idle',
      },
    };
    setNodes((nds) =>
      nds.some((n) => n.id === newNode.id) ? nds : [...nds, newNode],
    );
    setPickerOpen(false);
    message.success(`已把「${e.name}」加入组织编排，记得点「保存」`);
  }, [setNodes]);

  const handleAutoLayout = useCallback(() => {
    if (isLayoutLocked) return;
    layoutNodes();
  }, [layoutNodes, isLayoutLocked]);

  // 切换布局锁定
  const handleToggleLayoutLock = useCallback(() => {
    setIsLayoutLocked((prev) => !prev);
  }, []);

  // 缩放控制
  const handleZoomIn = useCallback(() => {
    zoomIn();
  }, [zoomIn]);

  const handleZoomOut = useCallback(() => {
    zoomOut();
  }, [zoomOut]);

  const handleFitView = useCallback(() => {
    fitView();
  }, [fitView]);

  // 删除节点（级联删除连线）
  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      setNodes((nds) => nds.filter((n) => n.id !== nodeId));
      setEdges((eds) => eds.filter((e) => e.source !== nodeId && e.target !== nodeId));
      onNodeDelete?.(nodeId);
    },
    [setNodes, setEdges, onNodeDelete]
  );

  // 复制节点
  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      const node = nodes.find((n) => n.id === nodeId);
      if (node) {
        const newNode: OrgNode = {
          ...node,
          id: `node-${Date.now()}`,
          data: {
            ...node.data,
            employeeId: `node-${Date.now()}`,
            name: `${node.data.name} (复制)`,
          },
          position: {
            x: node.position.x + 50,
            y: node.position.y + 50,
          },
        };
        setNodes((nds) => [...nds, newNode]);
      }
    },
    [nodes, setNodes]
  );

  // 节点变化处理（带防抖位置同步）
  const handleNodesChange = useCallback(
    (changes: NodeChange<OrgNode>[]) => {
      setHasChanges(true);
      if (!isLayoutLocked) {
        onNodesChange(changes);

        // v2.5: 收集位置变化，500ms 后批量同步
        changes.forEach((change) => {
          if (change.type === 'position' && change.position && change.dragging === false) {
            pendingPositionsRef.current.set(change.id, change.position);
          }
        });

        if (positionSyncTimerRef.current) clearTimeout(positionSyncTimerRef.current);
        positionSyncTimerRef.current = setTimeout(() => {
          if (!canvasOrgId) return;
          const positions = Array.from(pendingPositionsRef.current.entries());
          pendingPositionsRef.current.clear();
          positions.forEach(([id, position]) => {
            dispatch(syncNodePosition({ id, positionX: position.x, positionY: position.y }));
          });
        }, 500);
      }
    },
    [onNodesChange, isLayoutLocked, canvasOrgId, dispatch]
  );

  // 连线变化处理
  const handleEdgesChange = useCallback(
    (changes: EdgeChange<OrgEdge>[]) => {
      setHasChanges(true);
      onEdgesChange(changes);
    },
    [onEdgesChange]
  );

  // 组件卸载时 flush 待同步位置
  useEffect(() => {
    return () => {
      if (positionSyncTimerRef.current) clearTimeout(positionSyncTimerRef.current);
      if (canvasOrgId && pendingPositionsRef.current.size > 0) {
        Array.from(pendingPositionsRef.current.entries()).forEach(([id, position]) => {
          dispatch(syncNodePosition({ id, positionX: position.x, positionY: position.y }));
        });
        pendingPositionsRef.current.clear();
      }
    };
  }, [canvasOrgId, dispatch]);

  // 节点点击处理
  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: { id: string }) => {
      setSelectedNodeId(node.id);
      onNodeSelect?.(node.id);
    },
    [onNodeSelect]
  );

  // 节点详情更新
  const handleNodeDataChange = useCallback(
    (id: string, patch: Partial<OrgNode['data']>) => {
      setNodes((nds) =>
        nds.map((n) =>
          n.id === id ? { ...n, data: { ...n.data, ...patch } } : n,
        ),
      );
      recordActivity(`update-${id}-${Date.now()}`, '节点信息更新', id);
    },
    [setNodes, recordActivity],
  );

  /**
   * ⭐ v1.0.32 / plan 071 W4 —— **按模板真的建出团队**。
   *
   * 旧行为（handleApplyTemplate）只画**幽灵节点**（`tpl-<stamp>-<idx>`）
   * ⇒ 没有对应的员工行、没有编排边落到真实 id ⇒ 「默认组织」只是张示意图。
   *
   * 这里三件事一起做：
   * 1. `employee_create` 建出真员工（带角色 / 能力 / 权限 / 闸门字段）
   * 2. 画布节点绑定**真实** employeeId（`emp-node-<employeeId>`）
   * 3. 模板的 `presetEdges` ⇒ 真编排边
   */
  const handleBuildTeam = useCallback(
    async (template: OrgTemplate) => {
      const orgId = canvasOrgId ?? editorOrgId;
      if (!orgId) {
        message.warning('先选一个组织（或新建一个），再建团队');
        return;
      }
      try {
        const plans = planTeamFromTemplate(template, orgId);
        const created: Array<{ id: string }> = [];
        for (const plan of plans) {
          const emp = await invoke<{ id: string }>('employee_create', { input: plan.input });
          created.push({ id: emp.id });
        }
        const teamNodes = buildTeamNodes(template, created);
        const teamEdges = buildTeamEdges(template, teamNodes);
        setNodes(teamNodes);
        setEdges(teamEdges);
        setShowOrgManager(false);
        setSelectedNodeId(null);
        setTimeout(() => fitView(), 50);
        dispatch(setOrgStatus('active'));
        void dispatch(fetchEmployees(orgId));
        recordActivity(
          `build-team-${Date.now()}`,
          `按模板建团队：${template.name}`,
          `${created.length} 名员工 · ${teamEdges.length} 条编排关系`,
        );
        message.success(`已按「${template.name}」建出 ${created.length} 名员工`);
      } catch (err) {
        console.error('[org-canvas] build team failed:', err);
        message.error('建团队失败：' + (err instanceof Error ? err.message : String(err)));
      }
    },
    [canvasOrgId, editorOrgId, setNodes, setEdges, fitView, recordActivity, dispatch],
  );

  // 一键应用组织模板
  const handleApplyTemplate = useCallback(
    (template: OrgTemplate) => {
      const stamp = Date.now();
      const tplNodes: OrgNode[] = template.presetNodes.map((node, idx) => ({
        id: `tpl-${stamp}-${idx}`,
        type: 'org',
        position: node.position,
        data: {
          employeeId: `tpl-${stamp}-${idx}`,
          name: node.name ?? node.roleTitle,
          roleTitle: node.roleTitle,
          icon: node.icon,
          color: node.color,
          status: 'idle',
        },
      }));
      const tplEdges: OrgEdge[] = template.presetEdges.map((edge, idx) => ({
        id: `${edge.edgeType}-${stamp}-${idx}`,
        source: tplNodes[edge.sourceIndex]?.id ?? '',
        target: tplNodes[edge.targetIndex]?.id ?? '',
        type: edge.edgeType === 'hierarchy' ? 'hierarchy' : 'custom',
        data: { label: edge.label },
      }));
      setNodes(tplNodes);
      setEdges(tplEdges);
      setShowOrgManager(false);
      setSelectedNodeId(null);
      setTimeout(() => fitView(), 50);
      dispatch(setOrgStatus('active'));
      tplNodes.forEach((node) => {
        dispatch(
          updateNodeStatus({
            employeeId: node.data.employeeId,
            status: 'idle',
          }),
        );
      });
      // ⚠️ 与 useOrgCanvasSave 同一条纪律（plan 052 §0.2.4）：只有编辑对象**就是
      //   本地组织本人**（editorOrgId 有值且与落库 id 一致）时才回写内存快照。
      //   否则 `saveCurrentOrg` 在 currentOrgId 为 null 时会**新建**一个
      //   `org-<Date.now()>` 幽灵组织并写进 localStorage（实测本机攒出「组织 2..7」，
      //   那些边只活在内存、永远不进 DB）。从 CEO 右栏/舞台直接打开弹窗时就是这种状态。
      if (editorOrgId && editorOrgId === canvasOrgId) {
        dispatch(saveCurrentOrg({ name: template.name }));
      }
      recordActivity(
        `template-${stamp}`,
        `加载模板：${template.name}`,
        `${tplNodes.length} 节点 · ${tplEdges.length} 连线`,
      );
    },
    [setNodes, setEdges, fitView, recordActivity, dispatch, editorOrgId, canvasOrgId],
  );

  // 保存画布（逻辑见 hooks/useOrgCanvasSave.ts）
  const { save: handleSave, isSaving } = useOrgCanvasSave({
    // ⭐ 与加载同一个 id —— 二者不一致正是「保存成功但重开就没了」的根因
    orgId: canvasOrgId,
    // 仅当编辑中的是本地的组织时才回写 localStorage 快照，避免伪造 `org-<ts>` 幽灵组织
    localOrgId: editorOrgId ?? undefined,
    nodes,
    edges,
    onSaved: () => setHasChanges(false),
  });

  // ⭐ 发布到「发现」市场（plan 069 闭环的另一半）
  //
  //   与 handleExportOrg 的关系：**同一份数据，两个去向**。
  //   导出 = 存成文件给我自己；发布 = 交给市场给别人用。
  //   正文格式完全一致（都走 buildOrgTemplateSnapshot 的 nodes/edges），
  //   所以「我导出的」和「别人从市场装进来的」是同一个东西。
  const [publishSnapshot, setPublishSnapshot] = useState<any>(null);
  const [publishOpen, setPublishOpen] = useState(false);

  const handlePublishToMarket = useCallback(() => {
    if (nodes.length === 0) {
      message.warning('组织里还没有成员，没什么可发布的');
      return;
    }
    try {
      const snap = buildOrgTemplateSnapshot({
        nodes: nodes.map((node) => ({
          id: node.id,
          type: node.type,
          position: node.position,
          data: node.data as Record<string, unknown>,
        })),
        edges: edges.map((edge) => ({
          id: edge.id,
          source: edge.source,
          target: edge.target,
          type: edge.type,
          data: (edge.data || {}) as Record<string, unknown>,
        })),
        name: currentOrg?.name || '组织模板',
      });
      setPublishSnapshot(snap);
      setPublishOpen(true);
    } catch (err: any) {
      // buildOrgTemplateSnapshot 会校验（成员为 0 / 边指向不存在的节点等），
      // 这里必须把**具体哪一条**说出来，否则用户只知道「发布失败」
      message.error(err?.message || '发布失败：组织结构不完整');
    }
  }, [nodes, edges, currentOrg?.name]);

  // 导出组织架构
  const handleExportOrg = useCallback(() => {
    const exportData = {
      version: '1.0.0',
      exportedAt: new Date().toISOString(),
      nodes: nodes.map((node) => ({
        id: node.id,
        type: node.type,
        position: node.position,
        data: node.data,
      })),
      edges: edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: edge.type,
        data: edge.data,
      })),
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    // 文件名带上组织名，别再是一串时间戳
    a.download = `组织编排-${currentOrg?.name || 'org'}-${new Date()
      .toISOString()
      .slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    // ⚠️ 原先导出**毫无反馈**，用户不知道到底导出没导出（哪怕失败也不吭声）
    message.success(
      `已导出 ${nodes.length} 个节点 / ${edges.length} 条关系到「下载」目录`,
    );
  }, [nodes, edges, currentOrg?.name]);

  // 导入组织架构
  const handleImportOrg = useCallback(() => {
    if (fileInputRef.current) {
      fileInputRef.current.click();
    }
  }, []);

  // 处理文件导入
  const handleFileImport = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const data = JSON.parse(event.target?.result as string);
          // ⚠️ 原先只 `if (data.nodes)` 就 setNodes —— 传个 `{a:1}` 也能过，
          //   会把画布清成空数组且**一声不吭**。导入外来文件必须先校验形状。
          const okNodes =
            Array.isArray(data.nodes) &&
            data.nodes.every(
              (n: any) => n && typeof n.id === 'string' && n.position,
            );
          const okEdges =
            data.edges === undefined ||
            (Array.isArray(data.edges) &&
              data.edges.every((e: any) => e && e.source && e.target));
          if (!okNodes || !okEdges) {
            message.error(
              '导入失败：文件结构不符合组织编排格式（需要 nodes[{id,position}] / edges[{source,target}]）。',
            );
            return;
          }
          if (data.nodes.length === 0) {
            message.warning('该文件里没有任何节点，未做改动。');
            return;
          }
          setNodes(data.nodes);
          if (data.edges) setEdges(data.edges);
          setHasChanges(true); // ⭐ 导入后必须标脏，否则「保存」是灰的且用户不知道要存
          setTimeout(() => {
            fitView();
          }, 100);
          message.success(
            `已导入 ${data.nodes.length} 个节点 / ${(data.edges ?? []).length} 条关系` +
              `（尚未保存到数据库，请点「保存」）`,
          );
        } catch (error) {
          console.error('Failed to import organization chart:', error);
          message.error(
            `导入失败：文件不是合法 JSON（${error instanceof Error ? error.message : String(error)}）`,
          );
        }
      };
      reader.onerror = () => message.error('导入失败：无法读取文件');
      reader.readAsText(file);

      // 重置文件输入
      if (e.target) {
        e.target.value = '';
      }
    },
    [setNodes, setEdges, fitView]
  );

  // 首次进入的引导：真实员工优先、演示模板兜底 + 竞态闸门
  // （逻辑见 hooks/useOrgCanvasBootstrap.ts —— 不抽会越过 800 行硬阈值）
  useOrgCanvasBootstrap({
    employees,
    initialNodeCount: initialNodes.length,
    nodeCount: nodes.length,
    canvasLoaded,
    orgId: currentOrg?.id,
    setNodes,
    fallbackTemplate: orgTemplates[0],
    applyFallbackTemplate: handleApplyTemplate,
  });

  return (
    <div className={`h-full w-full relative ${showOrgManager ? 'flex flex-row-reverse' : ''}`}>
      {/* 组织管理面板（嵌入在画布左侧） */}
      {showOrgManager && (
        <OrgManagerPanel
          onClose={() => setShowOrgManager(false)}
          onApplyTemplate={handleApplyTemplate}
          onBuildTeam={handleBuildTeam}
          onImportOrg={(data) => {
            if (data.nodes) setNodes(data.nodes);
            if (data.edges) setEdges(data.edges);
            setTimeout(() => fitView(), 100);
          }}
        />
      )}

      <div className={`flex-1 relative min-w-0 ${showOrgManager ? '' : 'h-full w-full'}`}>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={handleFileImport}
        />

      {/* 顶部右侧操作栏 */}
      <div className="absolute top-4 right-4 z-10 flex items-center gap-2">
        <button
          type="button"
          onClick={handleImportOrg}
          className="px-3 py-1.5 text-sm bg-white border border-claude-border rounded-lg shadow hover:bg-claude-surfaceInset"
        >
          📥 导入
        </button>
        <button
          type="button"
          onClick={handleExportOrg}
          className="px-3 py-1.5 text-sm bg-white border border-claude-border rounded-lg shadow hover:bg-claude-surfaceInset"
        >
          📤 导出
        </button>
        <button
          type="button"
          onClick={handlePublishToMarket}
          title="把这支团队发布到「发现」市场，别人点「导入」就能建出同样的组织"
          className="px-3 py-1.5 text-sm bg-white border border-claude-border rounded-lg shadow hover:bg-claude-surfaceInset"
        >
          🌐 发布到市场
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={isSaving}
          className={`px-3 py-1.5 text-sm rounded-lg shadow transition-colors ${
            isSaving
              ? 'bg-indigo-300 text-white border border-indigo-300 cursor-wait'
              : hasChanges
                ? 'bg-indigo-500 text-white border border-indigo-500 hover:bg-indigo-600'
                : 'bg-white text-claude-textSecondary border border-claude-border hover:bg-claude-surfaceInset'
          }`}
          title={
            isSaving
              ? '正在保存…'
              : hasChanges
                ? '保存到本地数据库（重开应用后仍在）'
                : '没有改动'
          }
        >
          {isSaving ? '⏳ 保存中…' : `💾 保存${hasChanges ? ' *' : ''}`}
        </button>
        <button
          type="button"
          onClick={() => setShowChat((v) => !v)}
          className="px-3 py-1.5 text-sm bg-white border border-claude-border rounded-lg shadow hover:bg-claude-surfaceInset"
        >
          {showChat ? '隐藏聊天' : '💬 聊天'}
        </button>
        <button
          type="button"
          onClick={() => setShowMonitor((v) => !v)}
          className="px-3 py-1.5 text-sm bg-white border border-claude-border rounded-lg shadow hover:bg-claude-surfaceInset"
        >
          {showMonitor ? '隐藏监控' : '📊 监控'}
        </button>
        <button
          type="button"
          onClick={() => {
            console.log('[OrgEditorCanvas] 📋 任务 button clicked, toggling showTaskCenter from', showTaskCenter, 'to', !showTaskCenter);
            setShowTaskCenter((v) => !v);
          }}
          className="px-3 py-1.5 text-sm bg-white border border-claude-border rounded-lg shadow hover:bg-claude-surfaceInset"
        >
          {showTaskCenter ? '隐藏任务' : '📋 任务'}
        </button>
        <button
          type="button"
          onClick={() => setShowOrgManager(true)}
          className="px-3 py-1.5 text-sm bg-white border border-claude-border rounded-lg shadow hover:bg-claude-surfaceInset"
        >
          📋 列表
        </button>
      </div>

      {/* MiniMap 左侧缩放控制 — 竖着排列 */}
      <div className="absolute bottom-4 right-[200px] z-10 flex flex-col gap-1 bg-white rounded-xl shadow-lg border border-claude-border p-2">
        <button
          type="button"
          onClick={handleZoomIn}
          className="w-10 h-10 rounded-lg flex items-center justify-center text-claude-text hover:bg-claude-surfaceInset transition-colors text-lg"
          title={t('orgEditor.zoomIn')}
        >
          +
        </button>
        <button
          type="button"
          onClick={handleZoomOut}
          className="w-10 h-10 rounded-lg flex items-center justify-center text-claude-text hover:bg-claude-surfaceInset transition-colors text-lg"
          title={t('orgEditor.zoomOut')}
        >
          −
        </button>
        <button
          type="button"
          onClick={handleFitView}
          className="w-10 h-10 rounded-lg flex items-center justify-center text-claude-text hover:bg-claude-surfaceInset transition-colors"
          title={t('orgEditor.fitView')}
        >
          ⛶
        </button>
      </div>

      {/* ReactFlow Canvas */}
      <ReactFlow        nodes={nodes}
        edges={edges}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={onConnect}
        onNodeClick={handleNodeClick}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        className="bg-claude-bg"
      >
        <Background />
        <MiniMap />

        {/* 工具栏 */}
        <OrgToolbar
          onAddNode={handleAddNode}
          onAutoLayout={handleAutoLayout}
          isLayoutLocked={isLayoutLocked}
          onToggleLayoutLock={handleToggleLayoutLock}
          selectedEdgeType={selectedEdgeType}
          onEdgeTypeChange={setSelectedEdgeType}
        />
        
        {/* ⚠️ v1.0.33：原 `<EdgeTypeLegend />` 已删（用户拍板）。
          连线类型在 `OrgToolbar` 里**已有一个可交互的选择器**
          （orgEditor.edgeType + EDGE_TYPES.map）⇒ 左下角那个纯展示图例
          是同一份信息的重复渲染，删掉不影响任何功能。
          组件文件 EdgeTypeLegend.tsx 与 index.ts 的导出同步删除。 */}

        {/* 空状态提示 */}
        {nodes.length === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
            <div className="text-6xl mb-4">📊</div>
            <p className="text-lg font-medium text-claude-text">{t('orgEditor.emptyTitle')}</p>
            <p className="text-sm text-claude-textSecondary mt-1">{t('orgEditor.emptyDescription')}</p>
          </div>
        )}
      </ReactFlow>
      
      {/* 右键上下文菜单 */}
      <NodeContextMenu
        onEdit={onNodeEdit || (() => {})}
        onDelete={handleDeleteNode}
        onDuplicate={handleDuplicateNode}
        getNodeLabel={(id) => nodes.find((n) => n.id === id)?.data?.name ?? '该员工'}
      />

      {/* 节点详情面板 */}
      <NodeDetailPanel
        node={selectedNode}
        onClose={() => setSelectedNodeId(null)}
        onChange={handleNodeDataChange}
      />

      {/* 运行监控面板 */}
      {showMonitor && (
        <OrgMonitorPanel
          nodes={nodes}
          edges={edges}
          activities={runtimeActivities.length > 0 ? runtimeActivities : activities}
          onSelectNode={(id) => setSelectedNodeId(id)}
        />
      )}

      {/* 组织任务面板 */}
      {showTaskCenter && (
        <OrgTaskPanel onClose={() => setShowTaskCenter(false)} />
      )}

      <EmployeePickerModal
        open={pickerOpen}
        employees={employees}
        onCanvasEmployeeIds={nodes
          .map((n) => n.data?.employeeId)
          .filter((x): x is string => !!x)}
        onPick={handlePickEmployee}
        onClose={() => setPickerOpen(false)}
      />

      {/* 组织聊天面板 */}
      <OrgChatPanel
        isOpen={showChat}
        onClose={() => setShowChat(false)}
      />

      {/* ⭐ 发布到「发现」市场：正文已带过去，用户只补 slug/类目/定价即可提审 */}
      <MarketplacePublishModal
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        snapshot={publishSnapshot}
        sourceLabel={`组织编排 · ${currentOrg?.name || '未命名组织'}`}
      />
      </div>
    </div>
  );
};

export default OrgEditorCanvas;