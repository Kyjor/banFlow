import React, { useEffect, useState } from 'react';
import { Button, Descriptions, Modal, Space, Typography, notification } from 'antd';
import {
  dismissTrelloSyncFailure,
  getTrelloSyncFailure,
  listTrelloSyncFailures,
  retryTrelloSyncFailure,
  subscribeTrelloSyncFeedback,
} from '../../services/trelloSyncFeedback';

const { Paragraph, Text } = Typography;

function stopAnd(handler) {
  return (event) => {
    event.stopPropagation();
    handler();
  };
}

function showFailureToast(record, openDetails) {
  notification.error({
    key: record.id,
    message: record.title,
    description: (
      <span>
        {record.summary}
        <br />
        <span style={{ opacity: 0.75 }}>Click for details.</span>
      </span>
    ),
    duration: 0,
    placement: 'topRight',
    onClose: () => dismissTrelloSyncFailure(record.id),
    btn: (
      <Space>
        <Button size="small" onClick={stopAnd(() => openDetails(record.id))}>
          Details
        </Button>
        <Button
          size="small"
          type="primary"
          loading={record.retrying}
          onClick={stopAnd(() => {
            void retryTrelloSyncFailure(record.id);
          })}
        >
          Retry
        </Button>
      </Space>
    ),
    onClick: () => openDetails(record.id),
  });
}

/**
 * Listens for failed Trello writes and shows a persistent toast.
 * Clicking the toast opens this modal, which can retry the same write.
 */
export default function TrelloSyncFailureHost() {
  const [openId, setOpenId] = useState(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((current) => current + 1);
    const openDetails = (id) => {
      setOpenId(id);
      bump();
    };

    const unsubscribe = subscribeTrelloSyncFeedback((event) => {
      if (event.type === 'reported' || event.type === 'change') {
        const current = getTrelloSyncFailure(event.id);
        if (current) showFailureToast(current, openDetails);
        bump();
        return;
      }
      if (event.type === 'resolved') {
        notification.close(event.id);
        notification.success({
          message: 'Trello updated',
          description: event.successSummary,
          placement: 'topRight',
          duration: 4,
        });
        setOpenId((current) => (current === event.id ? null : current));
        bump();
        return;
      }
      if (event.type === 'dismissed') {
        notification.close(event.id);
        setOpenId((current) => (current === event.id ? null : current));
        bump();
      }
    });

    listTrelloSyncFailures().forEach((record) => showFailureToast(record, openDetails));

    return unsubscribe;
  }, []);

  const record = openId ? getTrelloSyncFailure(openId) : null;
  // Re-read the record after retry updates it in place.
  void version;

  return (
    <Modal
      title={record?.title || 'Trello sync failed'}
      visible={Boolean(record)}
      onCancel={() => setOpenId(null)}
      width={560}
      footer={[
        <Button
          key="dismiss"
          disabled={!record || record.retrying}
          onClick={() => record && dismissTrelloSyncFailure(record.id)}
        >
          Dismiss
        </Button>,
        <Button
          key="retry"
          type="primary"
          disabled={!record}
          loading={Boolean(record?.retrying)}
          onClick={() => record && retryTrelloSyncFailure(record.id)}
        >
          Retry
        </Button>,
      ]}
    >
      {record && (
        <>
          <Paragraph>{record.summary}</Paragraph>
          <Descriptions column={1} size="small" bordered>
            {record.detail.map((row) => (
              <Descriptions.Item key={row.label} label={row.label}>
                {row.value}
              </Descriptions.Item>
            ))}
            <Descriptions.Item label="Error">{record.error.headline}</Descriptions.Item>
            {record.error.status ? (
              <Descriptions.Item label="HTTP status">{record.error.status}</Descriptions.Item>
            ) : null}
          </Descriptions>
          {record.error.message ? (
            <Paragraph style={{ marginTop: 12 }} copyable={{ text: record.error.message }}>
              <Text type="secondary">{record.error.message}</Text>
            </Paragraph>
          ) : null}
          <Text type="secondary">
            {`Failed ${new Date(record.createdAt).toLocaleString()}`}
            {record.lastAttemptAt
              ? ` · Last retry ${new Date(record.lastAttemptAt).toLocaleString()}`
              : ''}
          </Text>
        </>
      )}
    </Modal>
  );
}
