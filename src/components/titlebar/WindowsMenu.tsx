import { Fragment } from 'react'
import { Menu } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { HELP_URLS, helpCenterUrl, openHelpUrl } from '@/lib/help-urls'
import { closeCurrentProject, pickAndOpenProject } from '@/lib/project-actions'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useUIStore } from '@/shared/stores/uiStore'

interface MenuEntry {
  name: string
  run: () => void
  disabled?: boolean
}

/**
 * The menu in the title bar on Windows. The main window has no native title
 * bar there, and the page covers the native menu (src/lib/menu.ts).
 */
export function WindowsMenu() {
  const { t, i18n } = useTranslation()
  const hasProject = useProjectStore(state => state.currentProject !== null)

  const groups: MenuEntry[][] = [
    [
      {
        name: t('menu.newProject'),
        run: () => useProjectStore.getState().setNewProjectDialogOpen(true),
      },
      { name: t('menu.openProject'), run: pickAndOpenProject },
      {
        name: t('menu.closeProject'),
        run: closeCurrentProject,
        disabled: !hasProject,
      },
    ],
    [
      {
        name: t('menu.preferences'),
        run: () => useUIStore.getState().setPreferencesOpen(true),
      },
    ],
    [
      {
        name: t('menu.officialWebsite'),
        run: () => openHelpUrl(HELP_URLS.officialWebsite),
      },
      {
        name: t('menu.documentation'),
        run: () => openHelpUrl(helpCenterUrl(i18n.language)),
      },
      {
        name: t('menu.reportIssue'),
        run: () => openHelpUrl(HELP_URLS.reportIssue),
      },
    ],
    [
      {
        name: t('menu.checkForUpdates'),
        run: () => useUIStore.getState().openAboutAndCheckUpdates(),
      },
      {
        name: t('menu.about', { appName: 'DataballPro' }),
        run: () => useUIStore.getState().setAboutOpen(true),
      },
    ],
  ]

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground hover:text-foreground"
          title={t('header.menu')}
        >
          <Menu className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-56 bg-panel border-border text-foreground"
      >
        {groups.map((group, index) => (
          <Fragment key={index}>
            {index > 0 && <DropdownMenuSeparator className="bg-panel-raised" />}
            {group.map(({ name, run, disabled }) => (
              <DropdownMenuItem
                key={name}
                onSelect={run}
                disabled={disabled}
                className="focus:bg-panel-hover focus:text-foreground cursor-pointer"
              >
                {name}
              </DropdownMenuItem>
            ))}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
