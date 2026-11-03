/**
 * Deploy the OpenAI chat proxy Lambda + HTTP API (AWS SAM).
 *
 * Prerequisites (once):
 *   1. AWS CLI configured (aws configure)
 *   2. AWS SAM CLI installed (https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html)
 *
 * Usage:
 *   node scripts/deploy-openai-lambda.mjs
 *   node scripts/deploy-openai-lambda.mjs --allowed-origin "https://main.xxxxx.amplifyapp.com"
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadEnvLocal } from './lib/scriptEnv.mjs'

const WINDOWS_SAM_PATHS = [
  'C:\\Program Files\\Amazon\\AWSSAMCLI\\bin\\sam.cmd',
  'C:\\Program Files (x86)\\Amazon\\AWSSAMCLI\\bin\\sam.cmd',
]

function samVersionCheck(cmd, shell) {
  if (shell) {
    return spawnSync(cmd, ['--version'], { encoding: 'utf8', shell: true })
  }
  return spawnSync(`"${cmd}" --version`, { encoding: 'utf8', shell: true })
}

function resolveSamCommand() {
  const probe = samVersionCheck('sam', true)
  if (probe.status === 0) return { cmd: 'sam', shell: true }

  if (process.platform === 'win32') {
    for (const candidate of WINDOWS_SAM_PATHS) {
      if (!existsSync(candidate)) continue
      const check = samVersionCheck(candidate, false)
      if (check.status === 0) return { cmd: candidate, shell: false }
    }
  }

  return null
}

function normalizeOrigin(value) {
  return String(value || '*').trim().replace(/\/+$/, '') || '*'
}

/** Comma-separated origins for CORS — trim each (spaces break browser CORS matching). */
function normalizeAllowedOrigins(value) {
  const raw = normalizeOrigin(value)
  if (raw === '*') return '*'
  return raw
    .split(',')
    .map((part) => part.trim().replace(/\/+$/, ''))
    .filter(Boolean)
    .join(',')
}

function jwtRole(key) {
  try {
    const payload = key.split('.')[1]
    if (!payload) return null
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return json.role || null
  } catch {
    return null
  }
}

function resolveAwsRegion(explicit) {
  return (
    String(explicit || '').trim() ||
    String(process.env.AWS_DEFAULT_REGION || '').trim() ||
    String(process.env.AWS_REGION || '').trim() ||
    'us-east-1'
  )
}

function parseArgs() {
  const args = process.argv.slice(2)
  let allowedOrigin = '*'
  let region = ''
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--allowed-origin' && args[i + 1]) {
      allowedOrigin = normalizeOrigin(args[i + 1])
      i += 1
      continue
    }
    if (args[i] === '--region' && args[i + 1]) {
      region = String(args[i + 1]).trim()
      i += 1
      continue
    }
    // npm on Windows often drops `--`; accept a bare URL as the origin.
    if (/^https?:\/\//i.test(args[i])) {
      allowedOrigin = normalizeOrigin(args[i])
    }
  }
  return { allowedOrigin, region: resolveAwsRegion(region) }
}

function ensureSamCli() {
  const sam = resolveSamCommand()
  if (sam) return sam
  console.error('AWS SAM CLI is not installed or not on PATH.')
  console.error('')
  console.error('Install on Windows (pick one):')
  console.error('  winget install Amazon.SAM-CLI')
  console.error('  Or download the MSI: https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html')
  console.error('')
  console.error('After install, open a new terminal and run:')
  console.error('  node scripts/deploy-openai-lambda.mjs --allowed-origin "https://app.automatisor.com"')
  process.exit(1)
}

function run(sam, args, options = {}) {
  let result
  if (sam.shell) {
    result = spawnSync(sam.cmd, args, { stdio: 'inherit', shell: true, ...options })
  } else {
    const rendered = args
      .map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg))
      .join(' ')
    result = spawnSync(`"${sam.cmd}" ${rendered}`, { stdio: 'inherit', shell: true, ...options })
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

function main() {
  loadEnvLocal()
  const { allowedOrigin: rawOrigin, region } = parseArgs()
  const allowedOrigin = normalizeAllowedOrigins(rawOrigin)

  const supabaseUrl = String(process.env.VITE_SUPABASE_URL || '').trim()
  const supabaseAnonKey = String(
    process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '',
  ).trim()
  const openaiKey = String(process.env.VITE_OPENAI_API_KEY || process.env.OPENAI_API_KEY || '').trim()

  if (!supabaseUrl || !supabaseAnonKey) {
    console.error('Missing VITE_SUPABASE_URL and SUPABASE_ANON_KEY (or VITE_SUPABASE_ANON_KEY) in .env.local')
    process.exit(1)
  }
  if (jwtRole(supabaseAnonKey) === 'service_role') {
    console.warn('')
    console.warn('Warning: Lambda Supabase key looks like service_role.')
    console.warn('Prefer SUPABASE_ANON_KEY=your-anon-key in .env.local for deploy (JWT validation only).')
    console.warn('')
  }
  if (!openaiKey) {
    console.error('Missing VITE_OPENAI_API_KEY or OPENAI_API_KEY in .env.local')
    process.exit(1)
  }

  const lambdaDir = resolve(process.cwd(), 'legacy/lambda')
  const stackName = 'abm-openai-chat'

  console.log(`Allowed origin: ${allowedOrigin}`)
  console.log(`AWS region: ${region}`)
  const sam = ensureSamCli()

  console.log('Building Lambda (SAM)…')
  run(sam, ['build'], { cwd: lambdaDir })

  console.log('Deploying stack…')
  run(sam, [
    'deploy',
    '--region',
    region,
    '--stack-name',
    stackName,
    '--resolve-s3',
    '--capabilities',
    'CAPABILITY_IAM',
    '--no-confirm-changeset',
    '--no-fail-on-empty-changeset',
    '--parameter-overrides',
    `SupabaseUrl=${supabaseUrl}`,
    `SupabaseAnonKey=${supabaseAnonKey}`,
    `OpenAIApiKey=${openaiKey}`,
    `AllowedOrigin=${allowedOrigin}`,
  ], { cwd: lambdaDir })

  console.log('')
  console.log('Fetching API URL…')
  function stackOutput(key) {
    const describe = spawnSync(
      'aws',
      [
        'cloudformation',
        'describe-stacks',
        '--region',
        region,
        '--stack-name',
        stackName,
        '--query',
        `Stacks[0].Outputs[?OutputKey==\`${key}\`].OutputValue`,
        '--output',
        'text',
      ],
      { encoding: 'utf8', shell: true },
    )
    return String(describe.stdout || '').trim()
  }

  const apiUrl = stackOutput('OpenAIChatUrl')
  const functionUrl = stackOutput('OnboardingLambdaUrl')
  const viteUrl = stackOutput('ViteOpenAiLambdaUrl')
  const lambdaChatUrl =
    viteUrl ||
    (functionUrl ? `${functionUrl.replace(/\/$/, '')}/openai/chat` : apiUrl)
  if (lambdaChatUrl) {
    console.log('')
    console.log('Add these to Amplify (and .env.local for local Lambda testing):')
    console.log(`  VITE_OPENAI_PROXY=lambda`)
    console.log(`  VITE_OPENAI_LAMBDA_URL=${lambdaChatUrl}`)
    console.log('')
    console.log('Onboarding logic runs in the browser; Lambda only proxies /openai/chat and /openai/responses.')
    if (apiUrl && functionUrl && apiUrl.includes('execute-api')) {
      console.log('')
      console.warn('Do NOT use the execute-api URL for VITE_OPENAI_LAMBDA_URL unless you redeployed with /openai/responses on HttpApi.')
      console.warn(`  HttpApi (legacy): ${apiUrl}`)
      console.warn(`  Function URL (preferred): ${lambdaChatUrl}`)
    }
    console.log('')
    console.log('Remove VITE_OPENAI_API_KEY from Amplify (key lives on Lambda only).')
  } else {
    console.log('Deploy finished. Check CloudFormation stack outputs for OpenAIChatUrl.')
  }
}

main()
