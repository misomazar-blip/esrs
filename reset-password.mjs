import { createClient } from '@supabase/supabase-js'

const supabaseUrl = process.env.SUPABASE_URL
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
const userId = process.env.RESET_USER_ID
const newPassword = process.env.RESET_NEW_PASSWORD

if (!supabaseUrl || !serviceRoleKey || !userId || !newPassword) {
  throw new Error('Chýba niektorá environment premenná.')
}

const supabase = createClient(supabaseUrl, serviceRoleKey)

const { data, error } = await supabase.auth.admin.updateUserById(userId, {
  password: newPassword,
})

if (error) {
  console.error('Reset zlyhal:', error.message)
  process.exit(1)
}

console.log('Heslo bolo úspešne zmenené pre:', data.user.email)