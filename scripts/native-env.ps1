# Dot-source this file to use project-owned development tools in the current PowerShell session.
# It changes only this process environment; no user or machine PATH, registry or service is touched.
param(
  [string]$RepositoryRoot = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path -LiteralPath $RepositoryRoot).Path
$tools = Join-Path $root ".build\tools"
$node = Join-Path $tools "node"
$jdk = Join-Path $tools "jdk21"
$git = Join-Path $tools "git"
$pg = Join-Path $tools "postgresql"
$python = Join-Path $root ".build\agent-runtime-venv\Scripts\python.exe"
$cache = Join-Path $root ".build\cache"

$pathParts = @(
  $node,
  (Join-Path $pg "bin"),
  (Join-Path $git "cmd"),
  (Join-Path $git "bin"),
  (Join-Path $git "usr\bin"),
  (Join-Path $jdk "bin")
) | Where-Object { Test-Path -LiteralPath $_ }

$env:Path = (($pathParts + @($env:Path)) -join ";")
$env:JAVA_HOME = $jdk
$env:MAVEN_USER_HOME = Join-Path $cache "maven-home"
$env:MAVEN_REPO_LOCAL = Join-Path $cache "maven-repository"
$env:PNPM_HOME = Join-Path $tools "pnpm-bin"
$env:npm_config_cache = Join-Path $cache "npm"
$env:npm_config_store_dir = Join-Path $cache "pnpm-store"
$env:PIP_CACHE_DIR = Join-Path $cache "pip"
$env:UV_CACHE_DIR = Join-Path $cache "uv"
$env:UV_PYTHON_INSTALL_DIR = Join-Path $tools "python310"
$env:PGDATA = Join-Path $root "data\local-dev\pgdata"
$env:PGHOST = "127.0.0.1"
# Keep in sync with nativeDefaults.postgresPort in scripts/native-tools.mjs.
$env:PGPORT = "55432"
$env:ONTOMATO_ENGINE_ROOT = Join-Path $tools "engines"
$env:AGENT_RUNTIME_PYTHON = $python
$env:M2_HOME = Join-Path $cache "maven-home"

if (Test-Path -LiteralPath $python) {
  Write-Host "[native-env] Python: $python"
} else {
  Write-Host "[native-env] Python venv is missing; run pnpm dev:native:setup" -ForegroundColor Yellow
}
Write-Host "[native-env] Project tools are now first on PATH for this PowerShell session."
