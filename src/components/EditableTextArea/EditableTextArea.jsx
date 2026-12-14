import React from 'react';
import { Input } from 'antd';
import * as PropTypes from 'prop-types';

const { TextArea } = Input;

class EditableTextArea extends React.Component {
  componentDidMount() {
    this.focus();
  }

  componentWillUnmount() {
    this.clearPendingSelect();
  }

  getTextarea = () => this.textInput?.resizableTextArea?.textArea || null;

  clearPendingSelect = () => {
    if (this.selectFrame) {
      cancelAnimationFrame(this.selectFrame);
      this.selectFrame = null;
    }
    (this.selectTimers || []).forEach((timer) => clearTimeout(timer));
    this.selectTimers = [];
  };

  selectText = (textarea, scroll) => {
    if (!textarea?.isConnected || this.userEdited) return;
    this.selecting = true;
    textarea.focus();
    const length = textarea.value?.length || 0;
    textarea.setSelectionRange(0, length);
    this.selecting = false;
    if (scroll) {
      textarea.scrollIntoView({ block: 'nearest' });
    }
  };

  scheduleSelectAll = (textarea, scrollFirst) => {
    if (!textarea || this.userEdited) return;
    this.clearPendingSelect();
    this.selectText(textarea, scrollFirst);
    this.selectFrame = requestAnimationFrame(() => this.selectText(textarea, false));
    this.selectTimers = [
      setTimeout(() => this.selectText(textarea, false), 0),
      setTimeout(() => this.selectText(textarea, false), 40),
      setTimeout(() => this.selectText(textarea, false), 120),
    ];
  };

  focus = () => {
    const { editing, selectAllOnFocus } = this.props;
    if (!editing) return;
    if (this.textInput?.focus) {
      this.textInput.focus();
    }
    const textarea = this.getTextarea()
      || (document.activeElement?.tagName === 'TEXTAREA' ? document.activeElement : null);
    if (!textarea) return;
    if (selectAllOnFocus) {
      this.scheduleSelectAll(textarea, true);
      return;
    }
    textarea.focus();
  };

  handleOnFocus = (event) => {
    if (this.selecting || this.userEdited) return;
    const { selectAllOnFocus } = this.props;
    const { value } = event.target;
    if (
      selectAllOnFocus
      || value === 'New Node'
      || value === 'New Parent'
    ) {
      this.scheduleSelectAll(event.target, false);
    }
  };

  markUserEdited = () => {
    this.userEdited = true;
    this.clearPendingSelect();
  };

  render() {
    const {
      autoSize,
      defaultValue,
      maxLength,
      onChange,
      onCtrlEnter,
      onMouseDown,
      placeholder,
      style,
      updateText,
    } = this.props;

    return (
      <TextArea
        ref={(input) => {
          this.textInput = input;
        }}
        // style={{border:"none"}}
        defaultValue={defaultValue}
        onClick={(event) => {
          event.stopPropagation();
        }}
        onFocus={this.handleOnFocus}
        onChange={onChange}
        onMouseDown={(event) => {
          this.markUserEdited();
          if (onMouseDown) onMouseDown(event);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && onCtrlEnter) {
            event.preventDefault();
            this.ignoreNextBlur = true;
            onCtrlEnter(event.currentTarget.value);
            return;
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            this.ignoreNextBlur = true;
            updateText(event.currentTarget.value);
            event.currentTarget.blur();
            return;
          }
          if (!event.ctrlKey && !event.metaKey && !event.altKey) {
            this.markUserEdited();
          }
        }}
        onBlur={(evt) => {
          if (this.ignoreNextBlur) {
            this.ignoreNextBlur = false;
            return;
          }
          updateText(evt.currentTarget.value);
        }}
        maxLength={maxLength}
        autoSize={autoSize}
        style={style}
        placeholder={placeholder}
      />
    );
  }
}

export default EditableTextArea;

EditableTextArea.propTypes = {
  autoSize: PropTypes.oneOfType([
    PropTypes.bool,
    PropTypes.shape({
      minRows: PropTypes.number,
      maxRows: PropTypes.number,
    }),
  ]),
  defaultValue: PropTypes.string,
  editing: PropTypes.bool,
  selectAllOnFocus: PropTypes.bool,
  maxLength: PropTypes.number,
  onChange: PropTypes.func,
  onCtrlEnter: PropTypes.func,
  onMouseDown: PropTypes.func,
  placeholder: PropTypes.string,
  // eslint-disable-next-line react/forbid-prop-types
  style: PropTypes.object,
  updateText: PropTypes.func.isRequired,
};

EditableTextArea.defaultProps = {
  autoSize: false,
  defaultValue: '',
  editing: false,
  selectAllOnFocus: false,
  maxLength: undefined,
  onChange: undefined,
  onCtrlEnter: undefined,
  onMouseDown: undefined,
  placeholder: '',
  style: {},
};
