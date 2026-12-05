/**
 * Record a lifecycle-email opt-out. Server-only (service role) write of
 * subscriptions.lifecycle_opted_out_at, set once. Never touches any other data.
 */
export async function recordLifecycleOptOut(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped admin client
  admin: any,
  userId: string
): Promise<'recorded' | 'already' | 'unavailable'> {
  if (!admin || !userId) return 'unavailable';
  try {
    const { data, error } = await admin
      .from('subscriptions')
      .update({ lifecycle_opted_out_at: new Date().toISOString() })
      .eq('user_id', userId)
      .is('lifecycle_opted_out_at', null)
      .select('user_id');
    if (error) {
      console.warn('recordLifecycleOptOut:', error.message);
      return 'unavailable';
    }
    if (Array.isArray(data) && data.length > 0) return 'recorded';
    const { data: row, error: readErr } = await admin
      .from('subscriptions')
      .select('lifecycle_opted_out_at')
      .eq('user_id', userId)
      .maybeSingle();
    if (readErr || !row) return 'unavailable';
    return row.lifecycle_opted_out_at ? 'already' : 'unavailable';
  } catch (e) {
    console.warn('recordLifecycleOptOut:', e instanceof Error ? e.message : e);
    return 'unavailable';
  }
}
