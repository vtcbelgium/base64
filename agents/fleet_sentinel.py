"""
OTHRYS Fleet Sentinel - Live vital checks for OTHRYS services.
Monitors privacy compliance and service health.
"""

import unittest
from unittest.mock import patch, MagicMock
import urllib.request
import urllib.error
import json
from datetime import datetime


class PrivacyChecker:
    """Checks privacy compliance for OTHRYS services."""
    
    def __init__(self):
        self.privacy_url = "https://othrys.be/legal/privacy"
    
    def check_privacy_link(self):
        """
        Check if privacy link is accessible.
        Returns tuple of (success: bool, status_code: int or None, error: str or None)
        """
        try:
            request = urllib.request.Request(self.privacy_url, method='GET')
            request.add_header('User-Agent', 'OTHRYS-Fleet-Sentinel/1.0')
            
            with urllib.request.urlopen(request, timeout=10) as response:
                status_code = response.status
                return (True, status_code, None)
        except urllib.error.HTTPError as e:
            return (False, e.code, str(e))
        except urllib.error.URLError as e:
            return (False, None, str(e))
        except Exception as e:
            return (False, None, str(e))


class FleetSentinel:
    """Main fleet sentinel class for monitoring OTHRYS services."""
    
    def __init__(self):
        self.privacy_checker = PrivacyChecker()
        self.services = {
            'base64': {
                'url': 'https://base64.othrys.be/',
                'privacy_check': True
            }
        }
    
    def check_service(self, service_name):
        """
        Check a specific service's vital signs.
        Returns dict with check results.
        """
        if service_name not in self.services:
            return {
                'service': service_name,
                'status': 'unknown',
                'checks': {},
                'timestamp': datetime.utcnow().isoformat()
            }
        
        service = self.services[service_name]
        checks = {}
        all_passed = True
        
        # Check privacy link if required
        if service.get('privacy_check', False):
            success, status_code, error = self.privacy_checker.check_privacy_link()
            checks['privacy'] = {
                'passed': success,
                'status_code': status_code,
                'error': error
            }
            if not success:
                all_passed = False
        
        return {
            'service': service_name,
            'status': 'healthy' if all_passed else 'degraded',
            'checks': checks,
            'timestamp': datetime.utcnow().isoformat()
        }
    
    def run_all_checks(self):
        """Run checks on all monitored services."""
        results = []
        for service_name in self.services:
            results.append(self.check_service(service_name))
        return results


def main():
    """Main entry point for fleet sentinel."""
    sentinel = FleetSentinel()
    results = sentinel.run_all_checks()
    
    print(json.dumps(results, indent=2))
    
    # Return non-zero exit code if any checks failed
    for result in results:
        if result['status'] != 'healthy':
            return 1
    return 0


class TestPrivacyChecker(unittest.TestCase):
    """Tests for PrivacyChecker class."""
    
    def setUp(self):
        self.checker = PrivacyChecker()
    
    @patch('urllib.request.urlopen')
    def test_check_privacy_link_success(self, mock_urlopen):
        """Test successful privacy link check."""
        mock_response = MagicMock()
        mock_response.status = 200
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response
        
        success, status_code, error = self.checker.check_privacy_link()
        
        self.assertTrue(success)
        self.assertEqual(status_code, 200)
        self.assertIsNone(error)
    
    @patch('urllib.request.urlopen')
    def test_check_privacy_link_http_error(self, mock_urlopen):
        """Test privacy link check with HTTP error (e.g., 402)."""
        mock_urlopen.side_effect = urllib.error.HTTPError(
            url='https://othrys.be/legal/privacy',
            code=402,
            msg='Payment Required',
            hdrs={},
            fp=None
        )
        
        success, status_code, error = self.checker.check_privacy_link()
        
        self.assertFalse(success)
        self.assertEqual(status_code, 402)
        self.assertIsNotNone(error)
    
    @patch('urllib.request.urlopen')
    def test_check_privacy_link_timeout(self, mock_urlopen):
        """Test privacy link check with timeout."""
        mock_urlopen.side_effect = urllib.error.URLError('Connection timed out')
        
        success, status_code, error = self.checker.check_privacy_link()
        
        self.assertFalse(success)
        self.assertIsNone(status_code)
        self.assertIsNotNone(error)


class TestFleetSentinel(unittest.TestCase):
    """Tests for FleetSentinel class."""
    
    def setUp(self):
        self.sentinel = FleetSentinel()
    
    @patch.object(PrivacyChecker, 'check_privacy_link')
    def test_check_service_healthy(self, mock_check):
        """Test service check when all checks pass."""
        mock_check.return_value = (True, 200, None)
        
        result = self.sentinel.check_service('base64')
        
        self.assertEqual(result['service'], 'base64')
        self.assertEqual(result['status'], 'healthy')
        self.assertTrue(result['checks']['privacy']['passed'])
    
    @patch.object(PrivacyChecker, 'check_privacy_link')
    def test_check_service_degraded(self, mock_check):
        """Test service check when privacy check fails."""
        mock_check.return_value = (False, 402, 'Payment Required')
        
        result = self.sentinel.check_service('base64')
        
        self.assertEqual(result['service'], 'base64')
        self.assertEqual(result['status'], 'degraded')
        self.assertFalse(result['checks']['privacy']['passed'])
        self.assertEqual(result['checks']['privacy']['status_code'], 402)
    
    def test_check_unknown_service(self):
        """Test check for unknown service."""
        result = self.sentinel.check_service('unknown_service')
        
        self.assertEqual(result['service'], 'unknown_service')
        self.assertEqual(result['status'], 'unknown')
    
    @patch.object(PrivacyChecker, 'check_privacy_link')
    def test_run_all_checks(self, mock_check):
        """Test running all service checks."""
        mock_check.return_value = (True, 200, None)
        
        results = self.sentinel.run_all_checks()
        
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]['service'], 'base64')
        self.assertEqual(results[0]['status'], 'healthy')


if __name__ == '__main__':
    unittest.main()
