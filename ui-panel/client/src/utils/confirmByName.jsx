import React from 'react';
import { Input, Modal, Typography } from 'antd';
import i18n from '../i18n';

/**
 * 不可逆、影响范围大的操作用的确认框：输入 name 之后才能点确定。
 * 一般的删除用 Modal.confirm 就够了，不要用这个。
 *
 * @param {{ title: string, content: React.ReactNode, name: string, okText: string, onOk: Function }} options
 */
export default function confirmByName({ title, content, name, okText, onOk }) {
  const dialog = Modal.confirm({
    title,
    width: 520,
    content: (
      <>
        <div style={{ marginBottom: 12 }}>{content}</div>
        <div style={{ marginBottom: 4 }}>
          {i18n.t('common.confirmByName')} <Typography.Text code copyable>{name}</Typography.Text>
        </div>
        <Input
          aria-label={i18n.t('common.confirmByName')}
          onChange={(e) => dialog.update({ okButtonProps: { disabled: e.target.value.trim() !== name } })}
        />
      </>
    ),
    okText,
    okType: 'danger',
    okButtonProps: { disabled: true },
    cancelText: i18n.t('common.action.cancel'),
    onOk,
  });
}
