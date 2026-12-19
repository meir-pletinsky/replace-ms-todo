import {
  Button,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
} from '@fluentui/react-components';
import type { MoveAction, MoveActions } from '../domain/moveRules';
import type { MoveTarget } from '../domain/moveRules';
import type { ListView, TaskRecord } from '../domain/types';
import { useI18n } from '../i18n';
import { AppIcon } from './icons';
import { displayTitle } from './viewModel';

export interface MoveMenuProps {
  task: TaskRecord;
  lists: readonly ListView[];
  /** Computed lazily, only while the menu is open. */
  getActions: () => MoveActions;
  /** Up/down/nesting are offered only where the order can be changed (List view, Manual sort). */
  reorderable: boolean;
  onMove: (target: MoveTarget) => void;
  onMoveToList: (listId: string) => void;
}

function MenuContent({
  task,
  lists,
  getActions,
  reorderable,
  onMove,
  onMoveToList,
}: MoveMenuProps) {
  const { t } = useI18n();
  const actions = getActions();

  const item = (
    label: string,
    action: MoveAction,
    icon: 'arrowUp' | 'arrowDown' | 'chevronRight',
  ) => (
    <MenuItem
      icon={<AppIcon name={icon} />}
      disabled={!action.allowed}
      secondaryContent={
        !action.allowed && action.reason ? t(`move.reason.${action.reason}`) : undefined
      }
      onClick={() => action.target && onMove(action.target)}
      key={label}
    >
      {label}
    </MenuItem>
  );

  const targets = lists.filter((list) => list.id !== task.listId);
  return (
    <MenuList>
      {reorderable ? (
        <>
          {item(t('move.up'), actions.moveUp, 'arrowUp')}
          {item(t('move.down'), actions.moveDown, 'arrowDown')}
          {item(t('move.makeSubtask'), actions.makeSubtask, 'chevronRight')}
          <MenuItem
            disabled={!actions.removeFromParent.allowed}
            secondaryContent={
              !actions.removeFromParent.allowed && actions.removeFromParent.reason
                ? t(`move.reason.${actions.removeFromParent.reason}`)
                : undefined
            }
            onClick={() =>
              actions.removeFromParent.target && onMove(actions.removeFromParent.target)
            }
          >
            {t('move.removeFromParent')}
          </MenuItem>
        </>
      ) : null}
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <MenuItem
            disabled={!actions.moveToList.allowed || targets.length === 0}
            secondaryContent={
              !actions.moveToList.allowed && actions.moveToList.reason
                ? t(`move.reason.${actions.moveToList.reason}`)
                : undefined
            }
          >
            {t('move.toList')}
          </MenuItem>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {targets.map((list) => (
              <MenuItem key={list.id} onClick={() => onMoveToList(list.id)}>
                <span dir="auto">{list.title}</span>
              </MenuItem>
            ))}
          </MenuList>
        </MenuPopover>
      </Menu>
    </MenuList>
  );
}

export function MoveMenu(props: MoveMenuProps) {
  const { t } = useI18n();
  return (
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        <Button
          appearance="subtle"
          icon={<AppIcon name="more" />}
          aria-label={t('task.moveMenu', {
            title: displayTitle(props.task) || t('common.untitled'),
          })}
        />
      </MenuTrigger>
      <MenuPopover>
        <MenuContent {...props} />
      </MenuPopover>
    </Menu>
  );
}
