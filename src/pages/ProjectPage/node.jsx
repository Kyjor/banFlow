/* eslint-disable react-hooks/exhaustive-deps,react/jsx-props-no-spreading */
import React, { useEffect, useState } from 'react';
import { Draggable } from '@atlaskit/pragmatic-drag-and-drop-react-beautiful-dnd-migration';
import { Card as AntCard, Tag, Tooltip } from 'antd';
import PropTypes from 'prop-types';
import {
  EllipsisOutlined,
  SettingOutlined,
  ClockCircleOutlined,
  CheckCircleOutlined,
} from '@ant-design/icons';
import TagController from '../../api/tag/TagController';
import styles from './node.module.scss';
import EditableTextArea from '../../components/EditableTextArea/EditableTextArea';
import StopWatch from '../../components/StopWatch/StopWatch';
import NodeQuickActions from '../../components/NodeQuickActions/NodeQuickActions';

const { Meta } = AntCard;

function ItemRender(props) {
  const { seconds } = props;

  return <StopWatch clickToToggle startingSeconds={seconds} />;
}

ItemRender.propTypes = {
  seconds: PropTypes.number.isRequired,
};

function Node(props) {
  const {
    deleteNode,
    index,
    isTimerRunning,
    focusNodeId,
    node,
    showModal,
    updateNodeTitle,
  } = props;
  const [isEditing, setIsEditing] = useState(false);
  const [isFirstEdit, setIsFirstEdit] = useState(
    () => Boolean(focusNodeId) && focusNodeId === node.id,
  );
  const [tagColors, setTagColors] = useState({});

  const handleOpen = (NodeTitle) => {
    showModal(NodeTitle);
  };
  const handleDelete = (nodeId, parentId) => {
    deleteNode(nodeId, parentId);
  };

  useEffect(() => {
    setIsFirstEdit(Boolean(focusNodeId) && focusNodeId === node.id);
  }, [focusNodeId, node.id]);

  const isDragDisabled = node.isLocked;

  useEffect(() => {
    const loadTagColors = async () => {
      try {
        const globalTags = await TagController.getTags();
        if (Array.isArray(globalTags)) {
          const map = {};
          globalTags.forEach((tag) => {
            map[tag.title || tag.id] = tag.color || '';
          });
          setTagColors(map);
        } else {
          setTagColors({});
        }
      } catch (e) {
        console.error('[Node] Error loading global tags:', e);
        setTagColors({});
      }
    };
    loadTagColors();
  }, []);

  const renderDueDate = () => {
    if (!node.dueDate) return null;

    const dueDate = new Date(node.dueDate);
    const isOverdue = dueDate < new Date();

    return (
      <Tooltip title={`Due: ${dueDate.toLocaleString()}`}>
        <Tag
          icon={<ClockCircleOutlined />}
          color={isOverdue ? 'red' : 'blue'}
          style={{ marginTop: '8px' }}
        >
          {dueDate.toLocaleDateString()}
        </Tag>
      </Tooltip>
    );
  };

  const renderLabels = () => {
    // Tags are Trello labels (canonical); skip duplicate label row when tags exist
    if (node.tags?.length || !node.labels || node.labels.length === 0) return null;

    return (
      <div style={{ marginTop: '8px' }}>
        {node.labels.map((label) => (
          <Tag key={label.id} color={label.color}>
            {label.name}
          </Tag>
        ))}
      </div>
    );
  };

  const renderChecklistProgress = () => {
    if (!node.checklist || node.checklist.checks.length === 0) return null;

    const completed = node.checklist.checks.filter(
      (check) => check.complete,
    ).length;
    const total = node.checklist.checks.length;
    const percentage = Math.round((completed / total) * 100);

    return (
      <Tooltip title={`${completed}/${total} items completed`}>
        <Tag
          icon={<CheckCircleOutlined />}
          color={percentage === 100 ? 'green' : 'blue'}
          style={{ marginTop: '8px' }}
        >
          {percentage}%
        </Tag>
      </Tooltip>
    );
  };

  const renderTags = () => {
    if (!node.tags || node.tags.length === 0) return null;

    return (
      <div
        style={{
          marginTop: '8px',
          display: 'flex',
          flexWrap: 'wrap',
          gap: '4px',
        }}
      >
        {node.tags.map((tag) => {
          const color = tagColors[tag] || 'default';
          return (
            <Tag key={tag} color={color} style={{ margin: 0 }}>
              {tag}
            </Tag>
          );
        })}
      </div>
    );
  };

  return (
    <Draggable
      draggableId={node.id}
      index={index}
      isDragDisabled={isDragDisabled || isTimerRunning}
    >
      {(provided) => (
        <div
          {...provided.draggableProps}
          {...provided.dragHandleProps}
          ref={provided.innerRef}
        >
          <AntCard
            className={styles.container}
            bodyStyle={{ whiteSpace: 'inherit', display: `flex` }}
            hoverable
            cover={
              node.coverImage && <img alt="example" src={node.coverImage} />
            }
            actions={[
              <SettingOutlined onClick={() => handleOpen(node)} />,
              <ItemRender key="time" seconds={node.timeSpent} />,
              <NodeQuickActions
                key="actions"
                button={<EllipsisOutlined />}
                node={node}
                deleteNode={handleDelete}
              />,
            ]}
          >
            <Meta
              title={
                <div
                  style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
                >
                  {node.isComplete && (
                    <CheckCircleOutlined
                      style={{
                        color: '#52c41a',
                        fontSize: '18px',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <span
                    style={{ flex: 1 }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    {isEditing || isFirstEdit ? (
                      <EditableTextArea
                        editing={isEditing || isFirstEdit}
                        selectAllOnFocus={isFirstEdit}
                        defaultValue={node.title}
                        maxLength={100}
                        autoSize={{ minRows: 1, maxRows: 6 }}
                        style={{
                          marginBottom: '10px',
                        }}
                        placeholder="Add node title here..."
                        onMouseDown={(event) => event.stopPropagation()}
                        onCtrlEnter={(value) => {
                          setIsEditing(false);
                          setIsFirstEdit(false);
                          updateNodeTitle(value, node.id, { createBelow: true });
                        }}
                        updateText={(value) => {
                          setIsEditing(false);
                          setIsFirstEdit(false);
                          updateNodeTitle(value, node.id);
                        }}
                      />
                    ) : (
                      <span
                        style={{ whiteSpace: 'normal', pointerEvents: 'none' }}
                      >
                        {node.title}
                      </span>
                    )}
                  </span>
                </div>
              }
              description={
                <>
                  {node.description}
                  {renderTags()}
                  {renderLabels()}
                  {renderDueDate()}
                  {renderChecklistProgress()}
                </>
              }
            />
          </AntCard>
        </div>
      )}
    </Draggable>
  );
}

Node.propTypes = {
  deleteNode: PropTypes.func.isRequired,
  index: PropTypes.number.isRequired,
  isTimerRunning: PropTypes.bool.isRequired,
  focusNodeId: PropTypes.string,
  // eslint-disable-next-line react/forbid-prop-types
  node: PropTypes.object.isRequired,
  saveTime: PropTypes.func.isRequired,
  showModal: PropTypes.func.isRequired,
  updateNodeTitle: PropTypes.func.isRequired,
};

export default Node;
