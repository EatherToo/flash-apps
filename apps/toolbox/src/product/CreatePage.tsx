import { useNavigate } from "react-router";
import { createProjectFromInput } from "@flash/toolbox-core";
import { Chat } from "./chat/Chat";
import { database } from "./infrastructure/app-context";
import { useModelSelection } from "./models/useModelSelection";
export function Component() {
  const navigate = useNavigate();
  const { selections, selection } = useModelSelection();
  return (
    <main className="create-page">
      <div className="create-heading">
        <h1>新建应用</h1>
        <p>说说你想解决的问题，或者描述一个简单的想法。</p>
      </div>
      <Chat
        inputKey="new"
        creation
        messages={[]}
        running={false}
        selections={selections}
        selection={selection}
        onSubmit={async (input) => {
          const project = await createProjectFromInput(database, input);
          await database.inputDrafts.delete("new");
          navigate(
            `/projects/${project.id}/edit?submission=${encodeURIComponent(input.id)}`,
          );
        }}
      />
      <p className="create-composer-note">
        先从一个功能开始，之后随时调整。发布后才能独立使用。
      </p>
    </main>
  );
}
