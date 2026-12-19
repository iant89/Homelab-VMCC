import { OverflowMenu } from '@enterprise-ui/react';
import type { ManagedService } from '../../../shared/types';
import { useServiceActions, type ServiceAction } from '../actions';

/** The three-dot context menu of a service (row or details page). */
export function ServiceMenu({ service, placement = 'bottom-end' }: { service: ManagedService; placement?: 'bottom-end' | 'bottom-start' }) {
  const { menuFor, run } = useServiceActions();
  return (
    <OverflowMenu
      label={`Actions for ${service.displayName} on ${service.vmName}`}
      items={menuFor(service)}
      onAction={(id) => run(id as ServiceAction, service)}
      presentation="auto"
      placement={placement}
    />
  );
}
