import path, { type PlatformPath } from "node:path"
import type { GovernedSkill } from "./types.js"
import type { PolicyEngine } from "../governance/types.js"

const SKILL_NAME_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SEMVER_REGEX = /^\d+\.\d+\.\d+$/
const MAX_INSTRUCTION_CHARS = 16_000

export class SkillSecurityError extends Error {
    readonly code:
        | 'INVALID_NAME'
        | 'INVALID_VERSION'
        | 'OVERSIZED_INSTRUCTIONS'
        | 'PATH_TRAVERSAL'
        | 'UNAUTHORIZED_TOOL_DEPENDENCY'
        | 'VERSION_CONFLICT'

    constructor(
        code: SkillSecurityError['code'],
        message: string,
    ) {
        super(message)
        this.name = 'SkillSecurityError'
        this.code = code
    }
}

export function assertSafeResourcePath(rootDir: string, relativeResource: string): string {
    if (path.isAbsolute(relativeResource)) {
        throw new SkillSecurityError(
            'PATH_TRAVERSAL',
            `Absolute resource path is forbidden: "${relativeResource}"`,
        )
    }

    const resolvedRoot = path.resolve(rootDir)
    const resolvedTarget = path.resolve(resolvedRoot, relativeResource)

    const rel = path.relative(resolvedRoot, resolvedTarget)

    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new SkillSecurityError(
            'PATH_TRAVERSAL',
            `Resource path escapes skill root directory: "${relativeResource}"`,
        )
    }

    return resolvedTarget
}

export function validateSkillStatic(skill: GovernedSkill): void {
    const { manifest, instructions, rootDir } = skill

    if (!SKILL_NAME_REGEX.test(manifest.name)) {
        throw new SkillSecurityError(
            'INVALID_NAME',
            `Invalid skill name "${manifest.name}": must be kebab-case`,
        )
    }
    if (!SEMVER_REGEX.test(manifest.version)) {
        throw new SkillSecurityError(
            'INVALID_VERSION',
            `Invalid skill version "${manifest.version}": expected semver (x.y.z)`,
        )
    }
    if (instructions.length > MAX_INSTRUCTION_CHARS) {
        throw new SkillSecurityError(
            'OVERSIZED_INSTRUCTIONS',
            `Skill "${manifest.name}" exceeds max size (${MAX_INSTRUCTION_CHARS} chars)`,
        )
    }
    for (const res of manifest.resources ?? []) {
        assertSafeResourcePath(rootDir, res)
    }
}

export async function validateSkillToolPermissions(
    skill: GovernedSkill,
    policyEngine: PolicyEngine,
    identity: { readonly tenantId: string; readonly userId: string },
): Promise<void> {
    for (const toolName of skill.manifest.requiredTools) {
        const decision = await policyEngine.evaluate({
            tenantId: identity.tenantId,
            userId: identity.userId,
            sessionId: 'skill-preflight',
            agentId: 'skill-validator',
            toolName,
            arguments: {},
            traceId: `skill-check-${skill.manifest.name}`,
        })
        if (decision.action === 'deny') {
            throw new SkillSecurityError(
                'UNAUTHORIZED_TOOL_DEPENDENCY',
                `Skill "${skill.manifest.name}" requires denied tool "${toolName}": ${decision.reason}`,
            )
        }
    }
}
