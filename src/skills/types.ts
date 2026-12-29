export interface SkillManifest {
    readonly name: string
    readonly version: string
    readonly description: string
    readonly tags: readonly string[]
    readonly requiredTools: readonly string[]
    readonly resources?: readonly string[]
}

export interface GovernedSkill {
    readonly manifest: SkillManifest,
    readonly instructions: string
    readonly rootDir: string
}
