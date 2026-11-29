import { Controls, ReactFlow, type Edge, type Node } from "@xyflow/react";
import { useCallback } from "react";
import "@xyflow/react/dist/style.css";

export function ExecutionGraphCanvas({ nodes, edges, onSelect, className = "", keepSelection = false }: {
  nodes: Node[];
  edges: Edge[];
  onSelect: (id: string | undefined) => void;
  className?: string;
  keepSelection?: boolean;
}) {
  const onSelectionChange = useCallback(({ nodes: selection }: { nodes: Node[] }) => {
    if (selection[0] || !keepSelection) onSelect(selection[0]?.id);
  }, [onSelect, keepSelection]);
  return (
    <div className={`osb-execution-canvas ${className}`}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onSelectionChange={onSelectionChange}
        onNodeClick={(_event, node) => onSelect(node.id)}
        fitView
        colorMode="system"
        nodesDraggable={false}
        nodesConnectable={false}
        edgesReconnectable={false}
        deleteKeyCode={null}
        zoomOnScroll={false}
        preventScrolling={false}
      >
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
