import React, { useState } from "react";
import TemplateListTab from "./TemplateListTab";
import TemplateEditorTab from "./TemplateEditorTab";

const TemplatesScannerSettings: React.FC = () => {
  // null: showing the list; "new" or a profile id: showing the editor.
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold text-white">Scan Profiles</h3>
      {editing === null ? (
        <TemplateListTab
          onEdit={(templateId) => setEditing(templateId)}
          onCreateNew={() => setEditing("new")}
        />
      ) : (
        <TemplateEditorTab
          key={editing}
          templateId={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
};

export default TemplatesScannerSettings;
