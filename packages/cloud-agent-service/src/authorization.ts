import type { CloudProject } from "./types";

export type ProjectPermission = "read" | "edit" | "delete";

export interface OwnedProjectReader {
  getOwnedProject(userId: string, projectId: string): Promise<CloudProject | null>;
}

export interface ProjectAccessRequest {
  userId: string;
  projectId: string;
  permission: ProjectPermission;
}

export class ProjectAuthorizationService {
  constructor(private readonly projects: OwnedProjectReader) {}

  async requireProjectAccess(
    request: ProjectAccessRequest,
  ): Promise<CloudProject> {
    const project = await this.projects.getOwnedProject(request.userId, request.projectId);
    if (!project)
      throw new ProjectAuthorizationError(
        "PROJECT_NOT_FOUND",
        "Project does not exist",
      );
    return project;
  }
}

export class ProjectAuthorizationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ProjectAuthorizationError";
  }
}
