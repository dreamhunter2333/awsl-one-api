import { useState, useEffect } from 'react'
import { PageContainer } from '@/components/ui/page-container'
import { createRequest } from './request'
import { RequestPanel } from './RequestPanel'
import { useSearchParams } from 'react-router-dom'

export default function PlaygroundPage() {
  const [params] = useSearchParams()
  const [request] = useState(createRequest)
  useEffect(() => request.dispose, [request])
  return (
    <PageContainer title="API 测试">
      <RequestPanel request={request} model={params.get('model')} />
    </PageContainer>
  )
}
