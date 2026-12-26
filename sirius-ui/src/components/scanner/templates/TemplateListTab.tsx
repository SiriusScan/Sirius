import React, { useState } from "react";
import { Button } from "~/components/lib/ui/button";
import { Badge } from "~/components/lib/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/lib/ui/dialog";
import { Edit, Eye, Trash2, Plus } from "lucide-react";
import { api } from "~/utils/api";
import {
  hasVulnerabilityScanType,
  summarizeScribeRefs,
  summarizeScriptRefs,
} from "~/utils/nseScriptIds";
import { orderedPhaseLabels } from "./editor/ScanPipelineSection";

interface TemplateListTabProps {
  onEdit: (templateId: string) => void;
  onCreateNew: () => void;
}

const TemplateListTab: React.FC<TemplateListTabProps> = ({
  onEdit,
  onCreateNew,
}) => {
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [templateToDelete, setTemplateToDelete] = useState<string | null>(null);

  const utils = api.useContext();
  const { data: templates, isLoading } = api.templates.getTemplates.useQuery();
  const { data: scripts } = api.store.getNseScripts.useQuery();
  const availableScriptIds = new Set((scripts ?? []).map((script) => script.id));
  const { data: scribeCatalog } = api.store.getScribeModules.useQuery();
  const scribeModules = scribeCatalog?.modules ?? [];

  const deleteMutation = api.templates.deleteTemplate.useMutation({
    onSuccess: () => {
      void utils.templates.getTemplates.invalidate();
      setDeleteDialogOpen(false);
      setTemplateToDelete(null);
    },
  });

  const handleDeleteClick = (templateId: string) => {
    setTemplateToDelete(templateId);
    setDeleteDialogOpen(true);
  };

  const handleConfirmDelete = () => {
    if (templateToDelete) {
      deleteMutation.mutate({ id: templateToDelete });
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-2" aria-busy="true">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-14 animate-pulse rounded-md bg-gray-800/50" />
        ))}
        <span className="sr-only">Loading scan profiles</span>
      </div>
    );
  }

  const sortedTemplates = [...(templates ?? [])].sort((a, b) => {
    if (a.type !== b.type) return a.type === "system" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-white">Scan profiles</h3>
          <p className="text-xs text-gray-400">
            Reusable scan settings: which phases run and which NSE scripts and
            Scribe modules they use.
          </p>
        </div>
        <Button onClick={onCreateNew}>
          <Plus className="mr-2 h-4 w-4" />
          New profile
        </Button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-gray-700/70">
        <table className="w-full text-left text-white">
          <thead className="bg-gray-800/50 text-xs uppercase tracking-wide text-gray-400">
            <tr>
              <th className="px-2 sm:px-4 py-2.5 font-medium">Profile</th>
              <th className="hidden px-2 sm:px-4 py-2.5 font-medium md:table-cell">Phases</th>
              <th className="px-2 sm:px-4 py-2.5 font-medium">Checks</th>
              <th className="px-2 sm:px-4 py-2.5 text-right font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sortedTemplates.length > 0 ? (
              sortedTemplates.map((template) => {
                const isSystem = template.type === "system";
                const { linkedScriptCount, missingScriptRefs, hasWildcard } =
                  summarizeScriptRefs(template.enabled_scripts, availableScriptIds);
                const scribe = summarizeScribeRefs(
                  template.enabled_scripts,
                  scribeModules,
                  template.type,
                  template.scan_options?.scan_types
                );
                const scanTypes = template.scan_options?.scan_types ?? [
                  "fingerprint",
                  "enumeration",
                  "vulnerability",
                ];
                const runsChecks = hasVulnerabilityScanType(scanTypes);
                const missing = missingScriptRefs + scribe.missingCount;
                const open = () => onEdit(template.id);

                return (
                  <tr
                    key={template.id}
                    // Clicking anywhere opens the profile; keyboard and screen
                    // reader users use the Edit/View button in the row.
                    onClick={open}
                    className="cursor-pointer border-t border-gray-700/70 transition-colors hover:bg-violet-600/5"
                  >
                    <td className="px-2 sm:px-4 py-3 align-top">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{template.name}</span>
                        <Badge
                          className={
                            isSystem
                              ? "bg-blue-600/20 text-[10px] text-blue-200"
                              : "bg-gray-700/60 text-[10px] text-gray-300"
                          }
                        >
                          {isSystem ? "Built-in" : "Custom"}
                        </Badge>
                      </div>
                      {template.description && (
                        <p className="mt-0.5 line-clamp-1 text-xs text-gray-400">
                          {template.description}
                        </p>
                      )}
                    </td>
                    <td className="hidden px-2 sm:px-4 py-3 align-top text-xs text-gray-400 md:table-cell">
                      {orderedPhaseLabels(scanTypes).join(" → ") || "None"}
                    </td>
                    <td className="px-2 sm:px-4 py-3 align-top text-xs">
                      {!runsChecks ? (
                        <span className="text-gray-500">Not running (no Vulnerability phase)</span>
                      ) : (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-gray-300">
                          {scribe.defaultsApply && (
                            <>
                              <Badge
                                variant="outline"
                                className="bg-violet-800/20 text-[10px] text-violet-200"
                              >
                                Default catalog
                              </Badge>
                              <span className="text-violet-300">
                                Curated default checks
                              </span>
                            </>
                          )}
                          {!hasWildcard && linkedScriptCount > 0 && (
                            <span>{linkedScriptCount} NSE</span>
                          )}
                          {scribe.selectedCount > 0 && (
                            <span>{scribe.selectedCount} Scribe</span>
                          )}
                          {!scribe.defaultsApply &&
                            linkedScriptCount + scribe.selectedCount === 0 && (
                              <span className="text-gray-500">No checks</span>
                            )}
                          {missing > 0 && (
                            <span className="text-yellow-400">{missing} missing</span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-2 sm:px-4 py-3 align-top">
                      <div className="flex flex-col items-end gap-1.5 sm:flex-row sm:justify-end">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={(e) => {
                            e.stopPropagation();
                            open();
                          }}
                          className="h-8 px-2 text-gray-300 hover:bg-violet-600/10 hover:text-white"
                          title={isSystem ? "View or copy profile" : "Edit profile"}
                          aria-label={`${isSystem ? "View" : "Edit"} ${template.name}`}
                        >
                          {isSystem ? <Eye className="h-4 w-4" /> : <Edit className="h-4 w-4" />}
                        </Button>
                        {!isSystem && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteClick(template.id);
                            }}
                            className="h-8 px-2 text-red-400 hover:bg-red-600/10 hover:text-red-300"
                            title="Delete profile"
                            aria-label={`Delete ${template.name}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={4} className="py-10 text-center text-sm text-gray-400">
                  No scan profiles yet.{" "}
                  <button
                    type="button"
                    onClick={onCreateNew}
                    className="text-violet-300 underline-offset-2 hover:underline"
                  >
                    Create one
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="bg-gray-800 text-white">
          <DialogHeader>
            <DialogTitle>Delete Scan Profile</DialogTitle>
            <DialogDescription className="text-gray-400">
              Are you sure you want to delete this scan profile? This action
              cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteDialogOpen(false)}
              className="bg-gray-700 text-white hover:bg-gray-600"
            >
              Cancel
            </Button>
            <Button
              onClick={handleConfirmDelete}
              className="bg-red-600 text-white hover:bg-red-700"
              disabled={deleteMutation.isLoading}
            >
              {deleteMutation.isLoading ? "Deleting..." : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default TemplateListTab;
