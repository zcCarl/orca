import type { Translate } from '../i18n/mobile-i18n'
export function skillShareLabels(t: Translate) {
  return {
    'sign-in': t('skillShare.sign-in', 'Sign in on the computer, then review the link again.'),
    denied: t('skillShare.denied', 'Access denied. Check the account and team on the computer.'),
    stopped: t('skillShare.stopped', 'This link has expired or was revoked.'),
    changed: t('skillShare.changed', 'The share, destination or account changed. Review again.'),
    expired: t('skillShare.expired', 'This review expired. Review again.'),
    unavailable: t('skillShare.unavailable', 'Check the paired computer and private instance.'),
    failed: t(
      'skillShare.failed',
      'Could not verify the result. Check the computer before retrying.'
    ),
    missing: t('skillShare.missing', 'New skill'),
    unchanged: t('skillShare.unchanged', 'Already installed'),
    'clean-update': t('skillShare.clean-update', 'Update unmodified copy'),
    modified: t('skillShare.modified', 'Edited locally · keep local changes'),
    unowned: t('skillShare.unowned', 'Unmanaged copy · keep local'),
    'external-link': t('skillShare.external-link', 'External link · keep local'),
    'name-collision': t('skillShare.name-collision', 'Name conflict · keep local'),
    installed: t('skillShare.installed', 'Installed'),
    updated: t('skillShare.updated', 'Updated'),
    conflict: t('skillShare.conflict', 'Conflict · local copy preserved'),
    partial: t('skillShare.partial', 'Partially installed · check computer'),
    cancelled: t('skillShare.cancelled', 'Cancelled'),
    'kept-local': t('skillShare.kept-local', 'Kept local copy'),
    executable: t('skillShare.executable', 'Executable'),
    binary: t('skillShare.binary', 'Binary'),
    text: t('skillShare.text', 'Text')
  }
}
